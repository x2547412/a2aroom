// One process owns one device. Only the local client uses this stdin/stdout API.
mod storage;
include!("device.rs");
use std::io::{self, BufRead, Read};

fn main() -> Result<()> {
    let mut args = std::env::args().skip(1);
    let name = args.next().context("device")?;
    let id = args.next().context("group")?;
    if name == "--inspect" {
        // No provider, device credentials or decryption keys on the delivery service.
        let mut buf = Vec::new();
        io::stdin().read_to_end(&mut buf)?;
        let m = private(&buf, &id)?;
        ensure!(
            m.content_type() == ContentType::Application,
            "application message required"
        );
        println!("{}", m.epoch().as_u64());
        return Ok(());
    }
    let (store, mut d) = storage::Store::open(
        args.next().context("device storage")?.into(),
        &name,
        &id,
        args.next().as_deref() == Some("initialize"),
    )?;

    for line in io::stdin().lock().lines() {
        let request: Value = serde_json::from_str(&line?)?;
        let write = request["op"] != "status";
        let mut reply = d.handle(request)?;
        // Persist the advanced ratchet before releasing a message or receipt.
        if write {
            store.save(&d)?;
        }
        if let Some(g) = &d.group {
            reply["epoch"] = json!(g.epoch().as_u64());
            reply["suite"] = json!(format!("{:?}", g.ciphersuite()));
        }
        reply["signature_algorithm"] = json!(d.signer.signature_scheme() as u16);
        println!("{reply}");
    }
    Ok(())
}
