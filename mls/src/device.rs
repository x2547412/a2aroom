use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD as B64};
use openmls::prelude::tls_codec::{Deserialize, Serialize};
use openmls::prelude::*;
use openmls_basic_credential::SignatureKeyPair;
use openmls_libcrux_crypto::Provider;
use serde_json::{Value, json};


const SUITE: Ciphersuite = Ciphersuite::MLS_256_XWING_CHACHA20POLY1305_SHA256_Ed25519;

fn capabilities() -> Capabilities {
    Capabilities::new(None, Some(&[SUITE]), None, None, None)
}

fn wire(msg: MlsMessageOut) -> Result<String> {
    Ok(B64.encode(msg.tls_serialize_detached()?))
}

fn private(bytes: &[u8], id: &str) -> Result<ProtocolMessage> {
    let msg = MlsMessageIn::tls_deserialize_exact(bytes)?.try_into_protocol_message()?;
    ensure!(
        matches!(&msg, ProtocolMessage::PrivateMessage(m) if m.aad().is_empty()),
        "expected MLS private message"
    );
    ensure!(msg.group_id().as_slice() == id.as_bytes(), "wrong group");
    Ok(msg)
}

struct Device {
    provider: Provider,
    signer: SignatureKeyPair,
    credential: CredentialWithKey,
    group: Option<MlsGroup>,
    id: String,
    owner: bool,
}

impl Device {
    fn new(name: &str, id: String) -> Result<Self> {
        let provider = Provider::new()?;
        ensure!(
            provider.crypto().supported_ciphersuites().contains(&SUITE),
            "required hybrid suite unavailable"
        );
        let signer = SignatureKeyPair::new(SUITE.signature_algorithm())?;
        signer.store(provider.storage())?;
        let credential = CredentialWithKey {
            credential: BasicCredential::new(name.as_bytes().to_vec()).into(),
            signature_key: signer.to_public_vec().into(),
        };
        let owner = name == "owner";
        let group = if owner {
            let config = MlsGroupCreateConfig::builder()
                .ciphersuite(SUITE)
                .capabilities(capabilities())
                .use_ratchet_tree_extension(true)
                .build();
            Some(MlsGroup::new_with_group_id(
                &provider,
                &signer,
                &config,
                GroupId::from_slice(id.as_bytes()),
                credential.clone(),
            )?)
        } else {
            None
        };
        Ok(Self {
            provider,
            signer,
            credential,
            group,
            id,
            owner,
        })
    }

    fn handle(&mut self, request: Value) -> Result<Value> {
        let op = request["op"].as_str().context("operation")?;
        let device = request["device"].as_str().unwrap_or_default();
        let data = B64.decode(request["data"].as_str().unwrap_or_default())?;
        let p = &self.provider;
        let key = &self.signer;
        if op == "status" {
            let mut members = std::collections::BTreeMap::new();
            // The credential map alone cannot detect two leaves with identical labels.
            let mut member_count = 0;
            if let Some(g) = &self.group {
                for member in g.members() {
                    member_count += 1;
                    members.insert(
                        std::str::from_utf8(member.credential.serialized_content())?.to_owned(),
                        json!({"algorithm":g.ciphersuite().signature_algorithm() as u16,"public":B64.encode(member.signature_key)}),
                    );
                }
            }
            return Ok(
                json!({"members":members,"memberCount":member_count,"active":self.group.as_ref().is_some_and(MlsGroup::is_active)}),
            );
        }
        if op == "package" && self.group.is_none() {
            let kp = KeyPackage::builder()
                .leaf_node_capabilities(capabilities())
                .build(SUITE, p, key, self.credential.clone())?;
            return Ok(json!({"data":B64.encode(kp.key_package().tls_serialize_detached()?)}));
        }
        if op == "join" && self.group.is_none() {
            let MlsMessageBodyIn::Welcome(w) =
                MlsMessageIn::tls_deserialize_exact(&data)?.extract()
            else {
                bail!("expected welcome")
            };
            let config = MlsGroupJoinConfig::builder()
                .use_ratchet_tree_extension(true)
                .build();
            let staged = match StagedWelcome::new_from_welcome(p, &config, w, None) {
                Ok(staged) => staged,
                Err(WelcomeError::NoMatchingKeyPackage) => {
                    return Ok(json!({"denied":"no_matching_key_package"}));
                }
                Err(e) => return Err(e.into()),
            };
            let g = staged.into_group(p)?;
            ensure!(
                g.group_id().as_slice() == self.id.as_bytes() && g.ciphersuite() == SUITE,
                "unexpected welcome"
            );
            self.group = Some(g);
            return Ok(json!({"joined":true}));
        }
        let Some(g) = self.group.as_mut() else {
            return Ok(json!({"denied":"not_joined"}));
        };
        match op {
            "approve" if self.owner => {
                let kp = KeyPackageIn::tls_deserialize_exact(&data)?
                    .validate(p.crypto(), ProtocolVersion::Mls10)?;
                ensure!(
                    !device.is_empty()
                        && kp.leaf_node().credential().serialized_content() == device.as_bytes(),
                    "wrong device"
                );
                ensure!(
                    !g.members()
                        .any(|m| m.credential.serialized_content() == device.as_bytes()),
                    "duplicate device"
                );
                let (commit, welcome, _) = g.add_members(p, key, &[kp])?;
                g.merge_pending_commit(p)?;
                Ok(json!({"commit":wire(commit)?,"welcome":wire(welcome)?}))
            }
            "revoke" if self.owner => {
                let index = g
                    .members()
                    .find(|m| m.credential.serialized_content() == device.as_bytes())
                    .context("unknown device")?
                    .index;
                ensure!(index != g.own_leaf_index(), "cannot remove owner");
                let (commit, _, _) = g.remove_members(p, key, &[index])?;
                g.merge_pending_commit(p)?;
                Ok(json!({"commit":wire(commit)?}))
            }
            "seal" => Ok(json!({"data":wire(g.create_message(p,key,&data)?)?})),
            "receive" => {
                let msg = private(&data, &self.id)?;

                let different_epoch = msg.epoch() != g.epoch();
                let processed = match g.process_message(p, msg) {
                    Ok(m) => m,
                    Err(ProcessMessageError::GroupStateError(
                        MlsGroupStateError::UseAfterEviction,
                    )) => return Ok(json!({"denied":"removed"})),
                    Err(ProcessMessageError::ValidationError(
                        ValidationError::WrongEpoch
                        | ValidationError::NoPastEpochData
                        | ValidationError::UnableToDecrypt(_),
                    )) if different_epoch => {
                        return Ok(json!({"denied":"different_epoch"}));
                    }
                    Err(e) => return Err(e.into()),
                };
                let from_owner = matches!(processed.sender(),Sender::Member(index) if *index==LeafNodeIndex::new(0));
                match processed.into_content() {
                    ProcessedMessageContent::ApplicationMessage(a) => {
                        Ok(json!({"data":B64.encode(a.into_bytes())}))
                    }
                    ProcessedMessageContent::StagedCommitMessage(c) if from_owner => {
                        g.merge_staged_commit(p, *c)?;
                        Ok(json!({"active":g.is_active()}))
                    }
                    _ => bail!("unsupported message"),
                }
            }
            _ => bail!("operation denied"),
        }
    }
}
