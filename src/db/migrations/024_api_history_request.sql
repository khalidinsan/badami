-- Lets a history entry be reopened exactly as it was sent
ALTER TABLE api_history ADD COLUMN params TEXT;
ALTER TABLE api_history ADD COLUMN body_type TEXT;
