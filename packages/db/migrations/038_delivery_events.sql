CREATE TABLE delivery_events (
  seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  case_id uuid NOT NULL REFERENCES cases(id) ON DELETE CASCADE,
  stage text NOT NULL,
  evidence jsonb NOT NULL,
  UNIQUE (case_id, stage)
);
