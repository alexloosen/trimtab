-- Keep a version even after resumption so a delayed hold cannot override a newer instruction.
CREATE TABLE external_step_controls (
  case_id uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  step text NOT NULL,
  held boolean NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  reason text NOT NULL,
  PRIMARY KEY (case_id, step)
);
