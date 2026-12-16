-- Keep human feedback independent from the automated verdict, including for previously recorded reviews.
-- In the external workflow only a human rejection with revision instructions requests a change.
CREATE VIEW pull_request_changes AS
SELECT p.id, p.case_id FROM pull_requests p
WHERE p.state = 'open' AND p.head_sha IS NOT NULL AND (
  EXISTS (SELECT 1 FROM pull_request_events e WHERE e.pull_request_id = p.id
    AND e.head_sha = p.head_sha AND NOT e.from_trimtab AND e.verdict = 'changes_requested')
  OR EXISTS (SELECT 1 FROM actions a WHERE a.case_id = p.case_id AND a.type = 'github.pr.merge'
    AND a.status = 'rejected' AND a.decided_by_type = 'human' AND length(btrim(a.decision_comment)) > 0
    AND a.target->>'repo' = p.repo AND a.target->>'pr' = p.number::text
    AND a.target->>'branch' = p.head AND a.payload->>'commit' = p.head_sha)
);
