-- Where to reach a person, and whether they want to be asked by email (ADR 0011).
ALTER TABLE users
  ADD COLUMN email            text UNIQUE CHECK (email ~ '^[^@\s]+@[^@\s]+$'),
  ADD COLUMN notify_by_email  boolean NOT NULL DEFAULT false;

-- One request per queued action and approver, answered by replying to the notification mail.
-- The one-time code is in the mail's subject; only its SHA-256 is stored, like other secrets.
CREATE TABLE approval_requests (
  id               uuid PRIMARY KEY,
  action_id        uuid NOT NULL REFERENCES actions (id),
  user_id          text NOT NULL REFERENCES users (id),
  code_hash        char(64) NOT NULL UNIQUE,
  -- The notification's Message-ID, so a copy that comes back into the mailbox is recognised.
  message_id       text NOT NULL UNIQUE,
  created_at       timestamptz NOT NULL DEFAULT now(),
  expires_at       timestamptz NOT NULL,
  used_at          timestamptz,
  UNIQUE (action_id, user_id)
);
