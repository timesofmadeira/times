-- Click counts for the article Summary and share buttons on timesofmadeira.com.
-- One row per Madeira day, article, button and position; each click adds 1.
-- Apply with: npx wrangler d1 execute tom-stats --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS clicks (
  day TEXT NOT NULL,       -- YYYY-MM-DD, Madeira time
  path TEXT NOT NULL,      -- article path, e.g. /madeira-bills-january
  button TEXT NOT NULL,    -- summary | whatsapp | facebook | x | copy
  position TEXT NOT NULL,  -- top (under the headline) | end (after the article)
  n INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path, button, position)
);

-- Latest known title per article path, for the admin's top-articles list.
CREATE TABLE IF NOT EXISTS pages (
  path TEXT PRIMARY KEY,
  title TEXT
);

-- Article reads, one row per Madeira day and article. The theme sends one
-- beacon per article page load; `readers` counts only the first load of that
-- article in a browser (remembered in localStorage, no cookie, no IP stored),
-- `views` counts every load.
CREATE TABLE IF NOT EXISTS views (
  day TEXT NOT NULL,       -- YYYY-MM-DD, Madeira time
  path TEXT NOT NULL,      -- article path, e.g. /madeira-bills-january
  readers INTEGER NOT NULL DEFAULT 0,
  views INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, path)
);
