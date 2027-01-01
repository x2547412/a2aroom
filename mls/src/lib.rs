#![cfg(target_arch = "wasm32")]
include!("device.rs");
include!("link.rs");
use wasm_bindgen::prelude::wasm_bindgen;

// Browser callers persist the returned snapshot under a non-extractable device key.
// Only the operation result is eligible for transmission.
fn step(name: &str, id: &str, state: &str, request: &str) -> Result<String> {
    let mut d = if state.is_empty() {
        Device::new(name, id.into())?
    } else {
        type Entries = Vec<(Vec<u8>, Vec<u8>)>;
        let (saved_name, saved_id, public, joined, entries): (
            String,
            String,
            Vec<u8>,
            bool,
            Entries,
        ) = serde_json::from_str(state)?;
        ensure!(name == saved_name && id == saved_id, "wrong device");
        let provider = Provider::new()?;
        provider.storage().values.write().unwrap().extend(entries);
        let signer =
            SignatureKeyPair::read(provider.storage(), &public, SUITE.signature_algorithm())
                .context("missing signer")?;
        let credential = CredentialWithKey {
            credential: BasicCredential::new(name.as_bytes().to_vec()).into(),
            signature_key: public.into(),
        };
        let group = MlsGroup::load(provider.storage(), &GroupId::from_slice(id.as_bytes()))?;
        ensure!(group.is_some() == joined, "missing group");
        Device {
            provider,
            signer,
            credential,
            group,
            id: id.into(),
            owner: name == "owner",
        }
    };
    let request: Value = serde_json::from_str(request)?;
    let linking = request["op"] == "link";
    let reply = if request["op"] == "direct-public" {
        // Never make callers parse persisted provider state to extract a key.
        json!({"algorithm": SUITE.signature_algorithm() as u16,
               "public": B64.encode(d.signer.to_public_vec())})
    } else if linking || request["op"] == "accept-link" {
        link(&mut d, &request)?
    } else {
        d.handle(request.clone())?
    };
    let name = if linking {
        request["device"].as_str().context("device")?
    } else {
        name
    };
    let values = d.provider.storage().values.read().unwrap();
    let entries: Vec<_> = values.iter().collect();
    let snapshot = serde_json::to_string(&(
        name,
        id,
        d.signer.to_public_vec(),
        d.group.is_some(),
        entries,
    ))?;
    Ok(serde_json::to_string(&(reply, snapshot))?)
}
#[wasm_bindgen]
pub fn mls(name: &str, id: &str, state: &str, request: &str) -> Result<String, String> {
    step(name, id, state, request).map_err(|_| "MLS operation failed".to_owned())
}
