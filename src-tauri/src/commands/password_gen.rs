use rand::Rng;
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
pub struct PasswordOptions {
    pub length: Option<usize>,
    pub uppercase: Option<bool>,
    pub lowercase: Option<bool>,
    pub numbers: Option<bool>,
    pub symbols: Option<bool>,
    pub exclude_ambiguous: Option<bool>,
}

#[derive(Serialize)]
pub struct GeneratedPassword {
    pub password: String,
    pub strength: String,
    pub entropy_bits: f64,
}

const LOWERCASE: &str = "abcdefghijklmnopqrstuvwxyz";
const UPPERCASE: &str = "ABCDEFGHIJKLMNOPQRSTUVWXYZ";
const NUMBERS: &str = "0123456789";
const SYMBOLS: &str = "!@#$%^&*()-_=+[]{}|;:,.<>?";

const AMBIGUOUS: &[char] = &['0', 'O', 'o', 'l', '1', 'I'];

/// Generate a random password with configurable options.
#[tauri::command]
pub fn generate_password(options: PasswordOptions) -> Result<GeneratedPassword, String> {
    let length = options.length.unwrap_or(20).clamp(4, 128);
    let use_upper = options.uppercase.unwrap_or(true);
    let use_lower = options.lowercase.unwrap_or(true);
    let use_numbers = options.numbers.unwrap_or(true);
    let use_symbols = options.symbols.unwrap_or(true);
    let exclude_ambiguous = options.exclude_ambiguous.unwrap_or(false);

    let mut charset = String::new();
    if use_lower {
        charset.push_str(LOWERCASE);
    }
    if use_upper {
        charset.push_str(UPPERCASE);
    }
    if use_numbers {
        charset.push_str(NUMBERS);
    }
    if use_symbols {
        charset.push_str(SYMBOLS);
    }

    if charset.is_empty() {
        return Err("At least one character type must be enabled".to_string());
    }

    if exclude_ambiguous {
        charset = charset.chars().filter(|c| !AMBIGUOUS.contains(c)).collect();
    }

    let chars: Vec<char> = charset.chars().collect();
    let charset_size = chars.len();

    if charset_size == 0 {
        return Err("Character set is empty after filtering".to_string());
    }

    let mut rng = rand::thread_rng();

    // Generate password ensuring at least one char from each enabled category
    let mut password: Vec<char> = Vec::with_capacity(length);

    // First, add one required char from each enabled category
    let mut required: Vec<String> = Vec::new();
    if use_lower {
        let s: String = LOWERCASE.chars().filter(|c| !exclude_ambiguous || !AMBIGUOUS.contains(c)).collect();
        if !s.is_empty() { required.push(s); }
    }
    if use_upper {
        let s: String = UPPERCASE.chars().filter(|c| !exclude_ambiguous || !AMBIGUOUS.contains(c)).collect();
        if !s.is_empty() { required.push(s); }
    }
    if use_numbers {
        let s: String = NUMBERS.chars().filter(|c| !exclude_ambiguous || !AMBIGUOUS.contains(c)).collect();
        if !s.is_empty() { required.push(s); }
    }
    if use_symbols {
        required.push(SYMBOLS.to_string());
    }

    for req_chars in &required {
        let req: Vec<char> = req_chars.chars().collect();
        let idx = rng.gen_range(0..req.len());
        password.push(req[idx]);
    }

    // Fill remaining with random chars from full charset
    while password.len() < length {
        let idx = rng.gen_range(0..charset_size);
        password.push(chars[idx]);
    }

    // Shuffle to avoid predictable positions of required chars
    for i in (1..password.len()).rev() {
        let j = rng.gen_range(0..=i);
        password.swap(i, j);
    }

    let entropy_bits = length as f64 * (charset_size as f64).log2();

    Ok(GeneratedPassword {
        password: password.into_iter().collect(),
        strength: strength_name(entropy_bits),
        entropy_bits,
    })
}

/// Bits of a generated password, from the number of choices for each part.
fn strength_name(entropy: f64) -> String {
    match entropy {
        bits if bits >= 80.0 => "Very Strong",
        bits if bits >= 60.0 => "Strong",
        bits if bits >= 40.0 => "Medium",
        _ => "Weak",
    }
    .to_string()
}

// ─── Passphrases ────────────────────────────────────────────────────

/// "EFF's Long Wordlist" by the Electronic Frontier Foundation, CC BY 3.0 US.
/// The dice numbers are left out.
const WORDS: &str = include_str!("eff_large_wordlist.txt");

#[derive(Deserialize)]
pub struct PassphraseOptions {
    pub words: Option<usize>,
    pub separator: Option<String>,
    pub capitalize: Option<bool>,
    pub number: Option<bool>,
}

/// Generate a passphrase of random words.
#[tauri::command]
pub fn generate_passphrase(options: PassphraseOptions) -> GeneratedPassword {
    let count = options.words.unwrap_or(5).clamp(3, 20);
    let separator: String = options.separator.unwrap_or_else(|| "-".to_string()).chars().take(5).collect();
    let list: Vec<&str> = WORDS.lines().collect();
    let mut rng = rand::thread_rng();
    let mut words: Vec<String> = (0..count)
        .map(|_| {
            let word = list[rng.gen_range(0..list.len())];
            match (options.capitalize, word.split_at(1)) {
                (Some(true), (first, rest)) => first.to_uppercase() + rest,
                _ => word.to_string(),
            }
        })
        .collect();
    let mut entropy_bits = count as f64 * (list.len() as f64).log2();
    if options.number == Some(true) {
        let place = rng.gen_range(0..count);
        words[place].push_str(&rng.gen_range(0..10).to_string());
        entropy_bits += (10.0 * count as f64).log2();
    }
    GeneratedPassword {
        password: words.join(&separator),
        strength: strength_name(entropy_bits),
        entropy_bits,
    }
}

// ─── Strength of existing passwords ─────────────────────────────────

#[derive(Serialize, Debug)]
pub struct Strength {
    /// 0 is guessed at once, 4 holds against an attack on a stolen hash
    pub score: u8,
    pub entropy_bits: f64,
}

/// Knows common passwords, names, dates and keyboard patterns. `hints` are texts
/// that an attacker tries first, such as the user name.
pub fn estimate_strength(password: &str, hints: &[&str]) -> Strength {
    // The time grows fast with the length, and this much decides already
    let start: String = password.chars().take(64).collect();
    let estimate = zxcvbn::zxcvbn(&start, hints);
    Strength {
        score: estimate.score() as u8,
        entropy_bits: estimate.guesses_log10() * std::f64::consts::LOG2_10,
    }
}

#[tauri::command]
pub fn password_strength(password: String) -> Strength {
    estimate_strength(&zeroize::Zeroizing::new(password), &[])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn vault_passphrases_follow_the_options() {
        assert_eq!(WORDS.lines().count(), 7776);
        let options = |json| serde_json::from_value::<PassphraseOptions>(json).unwrap();
        let phrase = generate_passphrase(options(serde_json::json!({
            "words": 6, "separator": " ", "capitalize": true, "number": true,
        })));
        let words: Vec<&str> = phrase.password.split(' ').collect();
        assert_eq!(words.len(), 6);
        assert!(words.iter().all(|word| word.starts_with(|c: char| c.is_ascii_uppercase())));
        assert_eq!(phrase.password.chars().filter(char::is_ascii_digit).count(), 1);
        assert!(phrase.entropy_bits > 77.5 && phrase.entropy_bits < 84.0);
    }

    #[test]
    fn vault_strength_knows_common_patterns() {
        assert!(estimate_strength("Password123!", &[]).score < 3);
        assert!(estimate_strength("qwertyuiop", &[]).score < 2);
        assert!(estimate_strength("khalidbadami", &["khalidbadami"]).score < 2);
        assert_eq!(estimate_strength("x9$Lq2!vRt7#mWz4", &[]).score, 4);
        assert_eq!(estimate_strength(&"vR7#".repeat(5000), &[]).score > 0, true);
    }
}
