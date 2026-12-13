-- A pre-existing data URL might be source text. Leave legacy rows unclassified.
ALTER TABLE "file_system_items"
  ADD COLUMN IF NOT EXISTS "content_encoding" TEXT,
  ADD COLUMN IF NOT EXISTS "original_byte_length" INTEGER;

-- A compatible db-push schema may already contain these columns and checks.
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'file_system_items'::regclass
      AND conname = 'file_system_items_content_encoding_check') THEN
    ALTER TABLE "file_system_items" ADD CONSTRAINT "file_system_items_content_encoding_check"
      CHECK ("content_encoding" IN ('text', 'binary-base64'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'file_system_items'::regclass
      AND conname = 'file_system_items_original_byte_length_check') THEN
    ALTER TABLE "file_system_items" ADD CONSTRAINT "file_system_items_original_byte_length_check"
      CHECK ("original_byte_length" >= 0);
  END IF;
END $$;
