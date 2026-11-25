-- A version activated by an approved policy.change action names that action (phase 4, ADR 0019),
-- which tells who proposed and who approved it. Versions activated by the server or the CLI have none.
ALTER TABLE policy_versions ADD COLUMN action_id uuid UNIQUE REFERENCES actions (id);
