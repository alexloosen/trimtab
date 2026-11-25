-- Where to report back once an action is decided and carried out (ADR 0024): an n8n workflow's
-- resume URL. It works like a key to that workflow run, so it stays here and out of every API answer.
ALTER TABLE actions ADD COLUMN callback_url text;
