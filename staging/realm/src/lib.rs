// Software realm storage adapter for Juicebox SecretsRequest (SDK 0.3.7).
// No PIN or reconstructed secret enters the realm.
use juicebox_marshalling::{from_slice, to_vec};
use juicebox_realm_api::requests::*;
use rand_chacha::{rand_core::SeedableRng, ChaCha20Rng};
use serde::{Deserialize, Serialize};
use wasm_bindgen::prelude::*;

#[derive(Serialize, Deserialize)]
struct Record {
    registration: Box<Register2Request>,
    count: u16,
    pending: bool,
}

#[wasm_bindgen]
pub fn handle(input: &[u8], stored: &[u8], seed: &[u8], write: bool) -> Result<Vec<u8>, JsError> {
    use SecretsRequest as Q;
    use SecretsResponse as A;
    let err = || JsError::new("invalid realm operation");
    let mut record: Option<Record> = if stored.is_empty() {
        None
    } else {
        Some(from_slice(stored).map_err(|_| err())?)
    };
    let req: Q = from_slice(input).map_err(|_| err())?;
    let response = match (req, record.as_mut()) {
        (Q::Register1, None) if write => A::Register1(Register1Response::Ok),
        (Q::Register2(registration), None) if write && registration.policy.num_guesses == 20 => {
            record = Some(Record {
                registration,
                count: 0,
                pending: false,
            });
            A::Register2(Register2Response::Ok)
        }
        (Q::Recover1, Some(r)) if !write => A::Recover1(if r.count >= 20 {
            Recover1Response::NoGuesses
        } else {
            Recover1Response::Ok {
                version: r.registration.version.clone(),
            }
        }),
        (Q::Recover2(q), Some(r)) if !write => {
            let k = &r.registration;
            A::Recover2(if r.count >= 20 {
                Recover2Response::NoGuesses
            } else if k.version != q.version {
                Recover2Response::VersionMismatch
            } else {
                let mut rng = ChaCha20Rng::from_seed(seed.try_into().map_err(|_| err())?);
                let (out, proof) = juicebox_oprf::blind_verifiable_evaluate(
                    &k.oprf_private_key,
                    &k.oprf_private_key.to_public_key(),
                    &q.oprf_blinded_input,
                    &mut rng,
                );
                r.count += 1;
                r.pending = true;
                Recover2Response::Ok {
                    oprf_signed_public_key: k.oprf_signed_public_key.clone(),
                    oprf_blinded_result: out,
                    oprf_proof: proof,
                    unlock_key_commitment: k.unlock_key_commitment.clone(),
                    num_guesses: 20,
                    guess_count: r.count,
                }
            })
        }
        (Q::Recover3(q), Some(r)) if !write => {
            let k = &r.registration;
            if !r.pending {
                return Err(err());
            }
            r.pending = false;
            A::Recover3(if q.version != k.version {
                Recover3Response::VersionMismatch
            } else if q.unlock_key_tag != k.unlock_key_tag {
                Recover3Response::BadUnlockKeyTag {
                    guesses_remaining: 20 - r.count,
                }
            } else {
                r.count = 0;
                Recover3Response::Ok {
                    encryption_key_scalar_share: k.encryption_key_scalar_share.clone(),
                    encrypted_secret: k.encrypted_secret.clone(),
                    encrypted_secret_commitment: k.encrypted_secret_commitment.clone(),
                }
            })
        }
        _ => return Err(err()),
    };
    let mut output = to_vec(&response).map_err(|_| err())?;
    let record = record.ok_or_else(err);
    let mut bytes = Vec::from((output.len() as u32).to_be_bytes());
    bytes.append(&mut output);
    if let Ok(r) = record {
        bytes.extend(to_vec(&r).map_err(|_| err())?)
    }
    Ok(bytes)
}
