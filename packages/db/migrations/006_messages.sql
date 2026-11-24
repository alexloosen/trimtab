-- A short, readable case reference for mail subjects ("[TT-42]"), so customer replies find their case.
ALTER TABLE cases ADD COLUMN number bigserial UNIQUE;

-- The conversation of a case. Message content is personal data and lives here, not in the audit log
-- (the audit entry keeps sender, subject and a hash of the body; see ADR 0009).
CREATE TABLE messages (
  id           uuid PRIMARY KEY,
  case_id      uuid NOT NULL REFERENCES cases (id),
  direction    text NOT NULL CHECK (direction IN ('in', 'out')),
  -- RFC 5322 Message-ID, without angle brackets. Unique, so a message is never imported twice.
  message_id   text NOT NULL UNIQUE,
  in_reply_to  text,
  "references" text[] NOT NULL DEFAULT '{}',
  from_address text NOT NULL,
  from_name    text,
  to_addresses text[] NOT NULL DEFAULT '{}',
  subject      text NOT NULL,
  text_body    text NOT NULL,
  sent_at      timestamptz NOT NULL,
  created_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX messages_case ON messages (case_id, sent_at);
