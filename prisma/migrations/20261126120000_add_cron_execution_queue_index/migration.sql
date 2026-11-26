-- Index des files de travail des workers sur `CronExecution` (diagnostic du 2026-11-26,
-- docs/ops/database-performance.md §3.5).
--
-- Les trois files (resync, live-sync, agrégats) cherchent leur prochaine tâche par
-- `action = ? AND status = 'queued' ORDER BY startedAt`, sans `clanId`, toutes les 2 à 3 s. Aucun index ne commençait
-- par `action` : chaque recherche relisait toute la table (195 405 lignes, 249 Mo, plus que le buffer pool de 128 Mo)
-- puis la triait — 2,1 s pour une file vide, en boucle. Les requêtes existantes prennent l'index d'elles-mêmes, sans
-- changement de code.
--
-- Attente de verrou bornée à 60 s : `lock_wait_timeout` vaut 86 400 s sur le serveur. Si une requête tenait encore la
-- table, l'ALTER attendrait sa fin en mettant en file toutes les suivantes (workers, pages) ; mieux vaut qu'il échoue.
-- Un échec arrête deploy.sh avant le build, l'ancien site continue de tourner ; relancer après
-- `npx prisma migrate resolve --rolled-back 20261126120000_add_cron_execution_queue_index`.
SET SESSION lock_wait_timeout = 60;

-- ALGORITHM=INPLACE, LOCK=NONE explicites : construction en ligne (~15 Mo), sans reconstruire la table ni bloquer les
-- écritures. Si MariaDB ne pouvait pas les honorer, la commande échouerait immédiatement au lieu de copier la table.
ALTER TABLE `CronExecution`
  ADD INDEX `CronExecution_action_status_startedAt_idx`(`action`, `status`, `startedAt`),
  ALGORITHM=INPLACE, LOCK=NONE;
