// Enrol a fresh MLS leaf. An archived signer attests only to the external
// commit. No old sending ratchet, leaf key or provider is installed locally.
use openmls_traits::signatures::Signer;

fn link_context(commit: &[u8]) -> Vec<u8> {
    [b"a2aroom/dm-device/v1\0".as_slice(), commit].concat()
}

fn link(d: &mut Device, request: &Value) -> Result<Value> {
    let name = request["device"].as_str().context("device")?;
    ensure!(name.len() == 36 && name.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'));
    let g = d.group.as_mut().context("group")?;
    ensure!(g.is_active() && g.members().count() >= 2);
    ensure!(
        !g.members()
            .any(|m| m.credential.serialized_content() == name.as_bytes())
    );
    if request["op"] == "link" {
        let info = g.export_group_info(d.provider.crypto(), &d.signer, true)?;
        let MlsMessageBodyIn::GroupInfo(info) =
            MlsMessageIn::tls_deserialize_exact(&info.tls_serialize_detached()?)?.extract()
        else {
            bail!("group info")
        };
        let mut next = Device::new(name, d.id.clone())?;
        let p = &next.provider;
        let (mut group, bundle) = MlsGroup::external_commit_builder()
            .with_config(
                MlsGroupJoinConfig::builder()
                    .use_ratchet_tree_extension(true)
                    .build(),
            )
            .build_group(p, info, next.credential.clone())?
            .leaf_node_parameters(
                LeafNodeParameters::builder()
                    .with_capabilities(capabilities())
                    .build(),
            )
            .load_psks(p.storage())?
            .build(p.rand(), p.crypto(), &next.signer, |_| true)?
            .finalize(p)?;
        group.merge_pending_commit(p)?;
        let bytes = bundle.into_commit().tls_serialize_detached()?;
        let signature = d
            .signer
            .sign(&link_context(&bytes))
            .map_err(|_| anyhow::anyhow!("link signature"))?;
        next.group = Some(group);
        *d = next;
        return Ok(json!({"commit":B64.encode(bytes),"signature":B64.encode(signature)}));
    }
    let bytes = B64.decode(request["commit"].as_str().context("commit")?)?;
    let signature = B64.decode(request["signature"].as_str().context("signature")?)?;
    let sponsor = request["sponsor"].as_str().context("sponsor")?;
    let member = g
        .members()
        .find(|m| m.credential.serialized_content() == sponsor.as_bytes())
        .context("unknown sponsor")?;
    d.provider.crypto().verify_signature(
        SUITE.signature_algorithm(),
        &link_context(&bytes),
        &member.signature_key,
        &signature,
    )?;
    let msg = MlsMessageIn::tls_deserialize_exact(&bytes)?.try_into_protocol_message()?;
    ensure!(
        matches!(msg, ProtocolMessage::PublicMessage(_))
            && msg.group_id() == g.group_id()
            && msg.epoch() == g.epoch()
    );
    let processed = g.process_message(&d.provider, msg)?;
    ensure!(matches!(processed.sender(), Sender::NewMemberCommit));
    let ProcessedMessageContent::StagedCommitMessage(c) = processed.into_content() else {
        bail!("expected commit")
    };
    ensure!(
        c.update_path_leaf_node()
            .context("leaf")?
            .credential()
            .serialized_content()
            == name.as_bytes()
    );
    ensure!(
        c.queued_proposals()
            .all(|q| matches!(q.proposal(), Proposal::ExternalInit(_)))
    );
    g.merge_staged_commit(&d.provider, *c)?;
    Ok(json!({"active":g.is_active()}))
}
