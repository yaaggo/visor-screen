//! End-to-end channel between an authorized phone and visor-service. Visor itself (and anything else running as the
//! user) only carries opaque bytes: it cannot forge a click on a UAC prompt nor read the Windows password.
//!
//!   phone   -> service  HELLO  phone public key (65) | phone nonce (16)
//!   service -> phone    HELLO  service public key (65) | one-time public key (65)
//!   key material = ECDH(phone, service) | ECDH(phone, one-time)          both sides prove who they are
//!   HKDF-SHA256(salt = SHA-256 of both hellos) -> one AES-256-GCM key per direction
//!   sealed message = AES-GCM with the message number as nonce: replayed, dropped or reordered messages do not open
use aes_gcm::{
    Aes256Gcm, KeyInit,
    aead::{Aead, Nonce},
};
use hkdf::Hkdf;
use p256::{PublicKey, SecretKey, ecdh::diffie_hellman, elliptic_curve::sec1::ToSec1Point};
use sha2::{Digest, Sha256};

pub const PUBLIC: usize = 65;
pub const HELLO: usize = PUBLIC + 16;

pub fn random<const N: usize>() -> [u8; N] {
    let mut out = [0u8; N];
    getrandom::fill(&mut out).expect("system random source");
    out
}

pub fn new_secret() -> SecretKey {
    loop {
        if let Ok(key) = SecretKey::from_slice(&random::<32>()) {
            return key;
        }
    }
}

pub fn public_bytes(key: &PublicKey) -> Vec<u8> {
    key.to_sec1_point(false).as_bytes().to_vec()
}

/// Uncompressed point on the curve; anything else is refused.
pub fn parse_public(bytes: &[u8]) -> Option<PublicKey> {
    if bytes.len() != PUBLIC || bytes[0] != 4 {
        return None;
    }
    PublicKey::from_sec1_bytes(bytes).ok()
}

pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn unhex(text: &str) -> Option<Vec<u8>> {
    if !text.is_ascii() || text.len() % 2 != 0 {
        return None;
    }
    (0..text.len()).step_by(2).map(|i| u8::from_str_radix(&text[i..i + 2], 16).ok()).collect()
}

/// Eight digits shown on the phone and in the administrator prompt on the PC: same number = same phone.
pub fn code(public: &[u8]) -> String {
    let d = Sha256::digest(public);
    let n = u64::from_be_bytes(d[..8].try_into().unwrap()) % 100_000_000;
    format!("{:04} {:04}", n / 10_000, n % 10_000)
}

struct Side {
    cipher: Aes256Gcm,
    count: u64,
}

impl Side {
    fn nonce(&mut self) -> Nonce<Aes256Gcm> {
        let mut nonce = Nonce::<Aes256Gcm>::default();
        nonce[4..].copy_from_slice(&self.count.to_be_bytes());
        self.count += 1;
        nonce
    }
}

/// One half per thread: messages from the phone, messages to the phone.
pub struct Opener(Side);
pub struct Sealer(Side);

impl Opener {
    pub fn open(&mut self, sealed: &[u8]) -> Option<Vec<u8>> {
        let nonce = self.0.nonce();
        self.0.cipher.decrypt(&nonce, sealed).ok()
    }
}
impl Sealer {
    pub fn seal(&mut self, plain: &[u8]) -> Option<Vec<u8>> {
        let nonce = self.0.nonce();
        self.0.cipher.encrypt(&nonce, plain).ok()
    }
}

/// Answers a phone's HELLO. `known` decides whether that public key is authorized.
pub fn accept(service: &SecretKey, hello: &[u8], known: impl Fn(&[u8]) -> bool) -> Option<(Opener, Sealer, Vec<u8>)> {
    if hello.len() != HELLO || !known(&hello[..PUBLIC]) {
        return None;
    }
    let phone = parse_public(&hello[..PUBLIC])?;
    let once = new_secret();
    let mut reply = public_bytes(&service.public_key());
    reply.extend(public_bytes(&once.public_key()));
    let mut shared = diffie_hellman(service.to_nonzero_scalar(), phone.as_affine()).raw_secret_bytes().to_vec();
    shared.extend_from_slice(diffie_hellman(once.to_nonzero_scalar(), phone.as_affine()).raw_secret_bytes());
    let salt = Sha256::new().chain_update(hello).chain_update(&reply).finalize();
    let kdf = Hkdf::<Sha256>::new(Some(&salt), &shared);
    shared.fill(0);
    let side = |info: &[u8]| {
        let mut key = [0u8; 32];
        kdf.expand(info, &mut key).ok()?;
        Some(Side { cipher: Aes256Gcm::new_from_slice(&key).ok()?, count: 0 })
    };
    Some((Opener(side(b"visor-admin phone")?), Sealer(side(b"visor-admin service")?), reply))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn pair() -> (SecretKey, SecretKey, Vec<u8>) {
        let (service, phone) = (new_secret(), new_secret());
        let mut hello = public_bytes(&phone.public_key());
        hello.extend(random::<16>());
        (service, phone, hello)
    }

    /// The phone's side, as src/lib/remote/admin.js does it.
    fn phone_side(phone: &SecretKey, hello: &[u8], reply: &[u8]) -> (Opener, Sealer) {
        let mut shared = Vec::new();
        for at in [0, PUBLIC] {
            let other = parse_public(&reply[at..at + PUBLIC]).unwrap();
            shared.extend_from_slice(diffie_hellman(phone.to_nonzero_scalar(), other.as_affine()).raw_secret_bytes());
        }
        let salt = Sha256::new().chain_update(hello).chain_update(reply).finalize();
        let kdf = Hkdf::<Sha256>::new(Some(&salt), &shared);
        let side = |info: &[u8]| {
            let mut key = [0u8; 32];
            kdf.expand(info, &mut key).unwrap();
            Side { cipher: Aes256Gcm::new_from_slice(&key).unwrap(), count: 0 }
        };
        (Opener(side(b"visor-admin service")), Sealer(side(b"visor-admin phone")))
    }

    #[test]
    fn both_sides_talk_and_order_matters() {
        let (service, phone, hello) = pair();
        let (mut pc, mut out, reply) = accept(&service, &hello, |_| true).unwrap();
        let (mut inbox, mut cell) = phone_side(&phone, &hello, &reply);
        let (a, b) = (cell.seal(b"key 13 1").unwrap(), cell.seal(b"key 13 0").unwrap());
        assert_eq!(pc.open(&a).unwrap(), b"key 13 1");
        assert!(pc.open(&a).is_none(), "replayed");
        assert_eq!(inbox.open(&out.seal(b"frame").unwrap()).unwrap(), b"frame");
        // The failed attempt used number 1, which is b's: a session with a gap never continues.
        assert!(pc.open(&b).is_none());
    }

    #[test]
    fn strangers_and_garbage_are_refused() {
        let (service, phone, hello) = pair();
        let allowed = public_bytes(&phone.public_key());
        assert!(accept(&service, &hello, |p| p == allowed).is_some());
        let (_, _, other) = pair();
        assert!(accept(&service, &other, |p| p == allowed).is_none());
        assert!(accept(&service, &hello[..80], |_| true).is_none());
        assert!(accept(&service, &[4u8; HELLO], |_| true).is_none(), "not on the curve");
        // Knowing the public key is not enough: without its secret the messages do not open.
        let (mut pc, _, reply) = accept(&service, &hello, |p| p == allowed).unwrap();
        assert!(pc.open(&phone_side(&new_secret(), &hello, &reply).1.seal(b"key 13 1").unwrap()).is_none());
    }

    #[test]
    fn hex_and_code() {
        assert_eq!(unhex(&hex(&[0, 255, 16])).unwrap(), [0, 255, 16]);
        assert!(unhex("zz").is_none() && unhex("abc").is_none() && unhex("é1").is_none());
        assert_eq!(code(&[4; 65]).len(), 9);
    }
}
