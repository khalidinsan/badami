-- A known text encrypted with the vault key. Decrypting it proves that a master
-- password is right before anything else is read or written with it.
ALTER TABLE vault_config ADD COLUMN verifier TEXT;
ALTER TABLE vault_config ADD COLUMN verifier_iv TEXT;
-- The salt that the verifier belongs to. Older versions change the password
-- without the verifier, which makes it worthless.
ALTER TABLE vault_config ADD COLUMN verifier_salt TEXT;
