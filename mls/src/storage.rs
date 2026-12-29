// Local device storage only. Never send a snapshot or its wrapping key over IPC.
use super::*;
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, AeadCore, OsRng, Payload},
};
use std::{
    fs::{self, File, OpenOptions},
    io::Write,
    os::unix::fs::{OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};
use zeroize::Zeroizing;

pub struct Store {
    dir: PathBuf,
    _lock: File,
    cipher: XChaCha20Poly1305,
    binding: Vec<u8>,
}

fn create(path: &Path) -> Result<File> {
    Ok(OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)?)
}

fn check(path: &Path, directory: bool) -> Result<()> {
    let meta = fs::symlink_metadata(path)?;
    ensure!(
        (if directory {
            meta.is_dir()
        } else {
            meta.is_file()
        }) && meta.permissions().mode() & 0o077 == 0,
        "unsafe device storage"
    );
    Ok(())
}

impl Store {
    pub fn open(dir: PathBuf, name: &str, id: &str, fresh: bool) -> Result<(Self, Device)> {
        check(&dir, true)?;
        let path = dir.join("lock");
        let lock = OpenOptions::new()
            .create(true)
            .truncate(false)
            .read(true)
            .write(true)
            .mode(0o600)
            .open(&path)?;
        check(&path, false)?;
        lock.try_lock().context("device already running")?;
        let key_path = dir.join("wrapping-key");
        let state = dir.join("state");
        if fresh {
            ensure!(!state.try_exists()?, "existing device state");
        }
        let cipher = if fresh {
            let key = Zeroizing::new(XChaCha20Poly1305::generate_key(&mut OsRng));
            let mut file = create(&key_path)?;
            file.write_all(key.as_slice())?;
            file.sync_all()?;
            XChaCha20Poly1305::new(&key)
        } else {
            check(&key_path, false)?;
            check(&state, false)?;
            let key = Zeroizing::new(fs::read(key_path)?);
            XChaCha20Poly1305::new_from_slice(&key)
                .map_err(|_| anyhow::anyhow!("invalid wrapping key"))?
        };
        let binding = serde_json::to_vec(&("room-mls-v1", name, id, SUITE as u16))?;
        let store = Self {
            dir,
            _lock: lock,
            cipher,
            binding,
        };
        let device = if fresh {
            let device = Device::new(name, id.to_owned())?;
            store.save(&device)?;
            device
        } else {
            store.restore(name, id, &fs::read(state)?)?
        };
        Ok((store, device))
    }

    pub fn save(&self, d: &Device) -> Result<()> {
        let values = d
            .provider
            .storage()
            .values
            .read()
            .map_err(|_| anyhow::anyhow!("storage unavailable"))?;
        let entries: Vec<_> = values.iter().collect();
        let plain = Zeroizing::new(serde_json::to_vec(&(
            d.signer.to_public_vec(),
            d.group.is_some(),
            entries,
        ))?);
        let nonce = XChaCha20Poly1305::generate_nonce(&mut OsRng);
        let encrypted = self
            .cipher
            .encrypt(
                &nonce,
                Payload {
                    msg: &plain,
                    aad: &self.binding,
                },
            )
            .map_err(|_| anyhow::anyhow!("device save failed"))?;
        let tmp = self.dir.join("state.tmp");
        if tmp.try_exists()? {
            fs::remove_file(&tmp)?;
        }
        let mut file = create(&tmp)?;
        file.write_all(&nonce)?;
        file.write_all(&encrypted)?;
        file.sync_all()?;
        fs::rename(tmp, self.dir.join("state"))?;
        File::open(&self.dir)?.sync_all()?;
        Ok(())
    }

    fn restore(&self, name: &str, id: &str, bytes: &[u8]) -> Result<Device> {
        let (nonce, body) = bytes.split_at_checked(24).context("truncated state")?;
        let plain = Zeroizing::new(
            self.cipher
                .decrypt(
                    XNonce::from_slice(nonce),
                    Payload {
                        msg: body,
                        aad: &self.binding,
                    },
                )
                .map_err(|_| anyhow::anyhow!("invalid device state"))?,
        );
        type Entries = Vec<(Vec<u8>, Vec<u8>)>;
        let (public, joined, entries): (Vec<u8>, bool, Entries) = serde_json::from_slice(&plain)?;
        let provider = Provider::new()?;
        provider.storage().values.write().unwrap().extend(entries);
        let signer =
            SignatureKeyPair::read(provider.storage(), &public, SUITE.signature_algorithm())
                .context("missing signer")?;
        ensure!(
            signer.signature_scheme() == SUITE.signature_algorithm()
                && signer.to_public_vec() == public,
            "inconsistent signer"
        );
        let credential = CredentialWithKey {
            credential: BasicCredential::new(name.as_bytes().to_vec()).into(),
            signature_key: public.into(),
        };
        let group = MlsGroup::load(provider.storage(), &GroupId::from_slice(id.as_bytes()))?;
        ensure!(
            group.is_some() == joined && (name != "owner" || joined),
            "incomplete group"
        );
        Ok(Device {
            provider,
            signer,
            credential,
            group,
            id: id.to_owned(),
            owner: name == "owner",
        })
    }
}
