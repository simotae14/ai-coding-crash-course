-- Merge duplicate (user_id, lesson_id) rows before the unique index can be created.
-- The surviving row is the lowest id in each group. It takes the most advanced status
-- (completed > in_progress > not_started) and the latest completed_at in the group.
UPDATE `lesson_progress` SET
  `status` = (
    SELECT CASE MAX(CASE `d`.`status` WHEN 'completed' THEN 2 WHEN 'in_progress' THEN 1 ELSE 0 END)
      WHEN 2 THEN 'completed' WHEN 1 THEN 'in_progress' ELSE 'not_started' END
    FROM `lesson_progress` `d`
    WHERE `d`.`user_id` = `lesson_progress`.`user_id` AND `d`.`lesson_id` = `lesson_progress`.`lesson_id`
  ),
  `completed_at` = (
    SELECT MAX(`d`.`completed_at`)
    FROM `lesson_progress` `d`
    WHERE `d`.`user_id` = `lesson_progress`.`user_id` AND `d`.`lesson_id` = `lesson_progress`.`lesson_id`
  )
WHERE `id` IN (
  SELECT MIN(`id`) FROM `lesson_progress` GROUP BY `user_id`, `lesson_id` HAVING COUNT(*) > 1
);--> statement-breakpoint
DELETE FROM `lesson_progress`
WHERE `id` NOT IN (SELECT MIN(`id`) FROM `lesson_progress` GROUP BY `user_id`, `lesson_id`);--> statement-breakpoint
DROP INDEX `lesson_progress_user_idx`;--> statement-breakpoint
CREATE UNIQUE INDEX `lesson_progress_user_lesson_unique` ON `lesson_progress` (`user_id`,`lesson_id`);
