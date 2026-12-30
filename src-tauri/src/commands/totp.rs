use super::vault::VaultState;
use serde::{Deserialize, Serialize};
use totp_rs::{Algorithm, Secret, TOTP};
use zeroize::Zeroizing;

#[derive(Serialize)]
pub struct TotpCode {
    pub code: String,
    pub remaining_seconds: u64,
    pub period: u64,
}

/// A TOTP secret to save
#[derive(Serialize, Deserialize, Clone, PartialEq)]
pub struct TotpInput {
    /// Base32, or an otpauth:// address that also has the other settings
    pub secret: Zeroizing<String>,
    #[serde(default = "default_digits")]
    pub digits: u32,
    #[serde(default = "default_period")]
    pub period: u64,
    #[serde(default = "default_algorithm")]
    pub algorithm: String,
}

fn default_digits() -> u32 {
    6
}

fn default_period() -> u64 {
    30
}

fn default_algorithm() -> String {
    "SHA1".to_string()
}

impl TotpInput {
    /// Base32 without spaces, with settings that can make a code.
    pub fn normalized(&self) -> Result<Self, String> {
        let mut totp = self.clone();
        if self.secret.trim().to_ascii_lowercase().starts_with("otpauth://") {
            let url = url::Url::parse(self.secret.trim())
                .map_err(|_| "This TOTP address can't be read.")?;
            if url.host_str() != Some("totp") {
                return Err("Only time-based codes (TOTP) are supported.".to_string());
            }
            totp.secret = Zeroizing::default();
            for (name, value) in url.query_pairs() {
                match &*name.to_ascii_lowercase() {
                    "secret" => totp.secret = Zeroizing::new(value.into_owned()),
                    "digits" => totp.digits = value.parse().unwrap_or(0),
                    "period" => totp.period = value.parse().unwrap_or(0),
                    "algorithm" => totp.algorithm = value.into_owned(),
                    _ => {}
                }
            }
        }
        totp.algorithm = totp.algorithm.to_uppercase().replace('-', "");
        totp.secret = clean_secret(&totp.secret);
        code_generator(&totp.secret, totp.digits, totp.period, &totp.algorithm)?;
        Ok(totp)
    }
}

/// Secrets are often shown in groups, in lower case, or with padding.
fn clean_secret(secret: &str) -> Zeroizing<String> {
    Zeroizing::new(
        secret
            .chars()
            .filter(|c| !c.is_whitespace() && !matches!(c, '-' | '='))
            .map(|c| c.to_ascii_uppercase())
            .collect(),
    )
}

/// Not `TOTP::new`: it refuses secrets under 128 bits, and many sites use 80.
fn code_generator(secret: &str, digits: u32, period: u64, algorithm: &str) -> Result<TOTP, String> {
    let algorithm = match algorithm {
        "SHA1" => Algorithm::SHA1,
        "SHA256" => Algorithm::SHA256,
        "SHA512" => Algorithm::SHA512,
        _ => return Err("This TOTP algorithm isn't supported.".to_string()),
    };
    if !(6..=8).contains(&digits) || !(1..=3600).contains(&period) {
        return Err("A TOTP code has 6 to 8 digits and a period of up to an hour.".to_string());
    }
    let bytes = Secret::Encoded(clean_secret(secret).to_string())
        .to_bytes()
        .ok()
        .filter(|bytes| !bytes.is_empty())
        .ok_or("Invalid TOTP secret. It has only the letters A to Z and the digits 2 to 7.")?;
    Ok(TOTP::new_unchecked(algorithm, digits as usize, 1, period, bytes, None, String::new()))
}

/// The code of this moment.
pub fn current_code(
    secret: &str,
    digits: u32,
    period: u64,
    algorithm: &str,
) -> Result<TotpCode, String> {
    let totp = code_generator(secret, digits, period, &algorithm.to_uppercase())?;
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_err(|e| format!("Time error: {e}"))?
        .as_secs();
    Ok(TotpCode {
        code: totp.generate(now),
        remaining_seconds: period - (now % period),
        period,
    })
}

/// Generate a TOTP code from an encrypted secret.
/// Decrypts the secret using the vault key, then generates the current code.
#[tauri::command]
pub fn totp_generate_code(
    secret: String,
    digits: Option<u32>,
    period: Option<u64>,
    algorithm: Option<String>,
    state: tauri::State<'_, VaultState>,
) -> Result<TotpCode, String> {
    let secret = state.decrypt(&secret)?;
    current_code(
        &secret,
        digits.unwrap_or(6),
        period.unwrap_or(30),
        algorithm.as_deref().unwrap_or("SHA1"),
    )
}

/// Validate a TOTP secret (check it's valid base32) without storing it.
#[tauri::command]
pub fn totp_validate_secret(secret: String) -> Result<bool, String> {
    let input = TotpInput {
        secret: Zeroizing::new(secret),
        digits: default_digits(),
        period: default_period(),
        algorithm: default_algorithm(),
    };
    Ok(input.normalized().is_ok())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn input(secret: &str) -> TotpInput {
        serde_json::from_value(serde_json::json!({ "secret": secret })).unwrap()
    }

    #[test]
    fn short_and_spaced_secrets_make_the_known_code() {
        // RFC 6238 uses this secret; at 59 seconds the code is 94287082
        let totp = input("gezd gnbv gy3t qojq gezd gnbv gy3t qojq").normalized().unwrap();
        assert_eq!(code_generator(&totp.secret, 8, 30, "SHA1").unwrap().generate(59), "94287082");
        // 80 bits
        assert_eq!(current_code("JBSWY3DPEHPK3PXP", 6, 30, "sha1").unwrap().code.len(), 6);
    }

    #[test]
    fn an_address_brings_its_settings() {
        let address = "otpauth://totp/A:b?secret=jbswy3dpehpk3pxp&digits=8&period=60&algorithm=SHA256";
        let totp = input(address).normalized().unwrap();
        assert_eq!(*totp.secret, "JBSWY3DPEHPK3PXP");
        assert_eq!((totp.digits, totp.period, &*totp.algorithm), (8, 60, "SHA256"));
        for bad in ["otpauth://hotp/A?secret=JBSWY3DPEHPK3PXP", "otpauth://totp/A", "not base32!", ""] {
            assert!(input(bad).normalized().is_err(), "{bad}");
        }
        assert!(current_code("JBSWY3DPEHPK3PXP", 6, 0, "SHA1").is_err());
    }
}
