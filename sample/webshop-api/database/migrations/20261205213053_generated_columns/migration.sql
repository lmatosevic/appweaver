-- appweaver:generated-columns
-- The generated columns of the models and their indexes, as the SQL migrations create them, recorded by
-- weaver migration new so the migrations match the database. Do not edit.
ALTER TABLE "Product" ADD COLUMN IF NOT EXISTS "search" tsvector GENERATED ALWAYS AS (to_tsvector('simple', "name" || ' ' || coalesce("description", ''))) STORED;
CREATE INDEX IF NOT EXISTS "Product_search_idx" ON "Product" USING gin ("search");
