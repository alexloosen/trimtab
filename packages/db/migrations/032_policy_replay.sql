-- Historical rows have no proposal-time evidence or budget snapshot. Never infer one from today's state.
ALTER TABLE actions ADD COLUMN replay_facts jsonb;
