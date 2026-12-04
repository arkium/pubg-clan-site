-- Power score : bots et esprit d'équipe (docs/TODO/score-bots-equipe.md, docs/features/ligue-clans.md §1 ter).
--
-- Deux colonnes facultatives, ajoutées à la fin des tables : le code d'avant ne les voit pas, le code d'après lit NULL
-- comme « inconnu » (bots : partie comptée 100 % ; mises à terre : partie hors de la mesure). Remplies à l'import et à
-- l'analyse de la télémétrie ; l'historique se rattrape par scripts/backfill-league-bots-team.ts.
--
-- Attente de verrou bornée à 60 s : `lock_wait_timeout` vaut 86 400 s sur le serveur. Un échec arrête deploy.sh avant le
-- build, l'ancien site continue de tourner ; relancer après
-- `npx prisma migrate resolve --rolled-back 20261203180000_add_league_bots_and_knocks_taken`. `IF NOT EXISTS` : si la
-- première table avait déjà sa colonne, la relance ne bute pas dessus.
SET SESSION lock_wait_timeout = 60;

-- ALGORITHM=INSTANT explicite (MariaDB 10.11) : seules les métadonnées changent, aucune copie de table. Si le serveur ne
-- pouvait pas l'honorer, la commande échouerait immédiatement au lieu de bloquer les écritures.
ALTER TABLE `SquadMatch` ADD COLUMN IF NOT EXISTS `botCount` INTEGER NULL, ALGORITHM=INSTANT;

ALTER TABLE `SquadMember` ADD COLUMN IF NOT EXISTS `knocksTaken` INTEGER NULL, ALGORITHM=INSTANT;
