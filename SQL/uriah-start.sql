-- The tutorial hands off to Richland hardline 153. Use its network spot
-- when reserving a new character. Existing positions stay untouched.
ALTER TABLE characters
  ALTER COLUMN x SET DEFAULT 12300,
  ALTER COLUMN y SET DEFAULT -704,
  ALTER COLUMN z SET DEFAULT 59700,
  ALTER COLUMN rotation SET DEFAULT 192,
  ALGORITHM=INSTANT;
