-- Role improvement proposals generated from recurring human corrections (Phase 9.1).
CREATE TABLE role_improvement_proposals (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  agent_id            text NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status              text NOT NULL CHECK (status IN ('pending', 'approved', 'rejected')),
  summary             text NOT NULL,
  base_markdown       text NOT NULL,
  proposed_markdown   text NOT NULL,
  evidence_action_ids uuid[] NOT NULL DEFAULT '{}',
  patterns            jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by_type     text NOT NULL,
  created_by_id       text NOT NULL,
  decided_by_type     text,
  decided_by_id       text,
  decision_comment    text,
  created_at          timestamptz NOT NULL DEFAULT now(),
  decided_at          timestamptz
);

CREATE INDEX role_improvement_proposals_agent_idx
  ON role_improvement_proposals (agent_id, created_at DESC);
