-- SQLite cannot add a NOT NULL column without a default to a table that has rows. The DEFAULT 0 exists only so the ALTER succeeds; every existing row is backfilled below and the app always supplies list_price on insert.
ALTER TABLE `purchases` ADD `list_price` integer NOT NULL DEFAULT 0;--> statement-breakpoint
-- Backfill with the course's current price. Approximation: rows created before this column existed may have been sold at a different list price.
UPDATE `purchases` SET `list_price` = (SELECT `price` FROM `courses` WHERE `courses`.`id` = `purchases`.`course_id`);
