ALTER TABLE actions ADD COLUMN execution_mode text
  CHECK (execution_mode IN ('pending', 'simulated', 'internal', 'real'));
