-- Pull requests that pr.open actions created, tracked so their reviews and merge reach the case (ADR 0013).
CREATE TABLE pull_requests (
  id                   uuid PRIMARY KEY,
  case_id              uuid NOT NULL REFERENCES cases (id),
  repo                 text NOT NULL,
  number               integer NOT NULL CHECK (number > 0),
  url                  text NOT NULL,
  head                 text NOT NULL,
  base                 text NOT NULL,
  state                text NOT NULL DEFAULT 'open' CHECK (state IN ('open', 'merged', 'closed')),
  opened_by_action_id  uuid NOT NULL REFERENCES actions (id),
  created_at           timestamptz NOT NULL DEFAULT now(),
  updated_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (repo, number)
);

CREATE INDEX pull_requests_case ON pull_requests (case_id);
CREATE INDEX pull_requests_open ON pull_requests (state) WHERE state = 'open';

-- What happened to them on GitHub. Like mail, the text lives here and the audit log keeps a hash.
CREATE TABLE pull_request_events (
  id               uuid PRIMARY KEY,
  pull_request_id  uuid NOT NULL REFERENCES pull_requests (id),
  -- GitHub's identity of the event ("comment:123", "review:456", "merged"), so polling twice stores it once.
  external_id      text NOT NULL,
  kind             text NOT NULL CHECK (kind IN ('comment', 'review', 'merged', 'closed')),
  author           text NOT NULL,
  body             text NOT NULL DEFAULT '',
  url              text,
  occurred_at      timestamptz NOT NULL,
  created_at       timestamptz NOT NULL DEFAULT now(),
  UNIQUE (pull_request_id, external_id)
);
