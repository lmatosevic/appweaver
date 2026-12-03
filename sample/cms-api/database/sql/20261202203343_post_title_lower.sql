-- Searching the posts by their title, whatever its case
CREATE INDEX IF NOT EXISTS "Post_title_lower_idx" ON "Post" (lower("title"));
