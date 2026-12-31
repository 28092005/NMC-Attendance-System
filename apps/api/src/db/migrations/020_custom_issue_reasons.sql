-- Allow Admin-configurable custom issue / reissue & temp-pass reasons (2-60 chars)
ALTER TABLE id_cards
  DROP CONSTRAINT IF EXISTS id_cards_issue_reason_check;

ALTER TABLE id_cards
  ADD CONSTRAINT id_cards_issue_reason_check
  CHECK (char_length(trim(issue_reason)) BETWEEN 2 AND 60);
