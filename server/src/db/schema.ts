import { sql } from 'drizzle-orm'
import { integer, sqliteTable, text } from 'drizzle-orm/sqlite-core'

export const footballers = sqliteTable('footballers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  wikipedia_url: text('wikipedia_url').notNull().unique(),
  nationality: text('nationality'),
  position: text('position'),
  all_positions: text('all_positions'),
  // Read out of the article's body when the infobox gives only a half of the
  // pitch. See migration 0120 and services/positions.ts for the precedence.
  prose_position: text('prose_position'),
  custom_position: text('custom_position'),
  style_of_play: text('style_of_play'),
  born: text('born'),
  // A full ISO date or a bare year; null means the article records no
  // death. See migration 0124 — a year-only death prints no age.
  died: text('died'),
  birthplace: text('birthplace'),
  full_name: text('full_name'),
  first_name: text('first_name'),
  surname: text('surname'),
  name_confirmed: integer('name_confirmed').notNull().default(0),
  /// A display name chosen by hand, which a rescrape leaves alone. See 0127.
  name_pinned: integer('name_pinned').notNull().default(0),
  name_ambiguous: integer('name_ambiguous').notNull().default(0),
  name_split_reason: text('name_split_reason'),
  height_cm: integer('height_cm'),
  photo_url: text('photo_url'),
  honors_champions_league: integer('honors_champions_league').notNull().default(0),
  honors_fa_cup:           integer('honors_fa_cup').notNull().default(0),
  honors_league_cup:       integer('honors_league_cup').notNull().default(0),
  honors_club_world_cup:   integer('honors_club_world_cup').notNull().default(0),
  honors_world_cup:        integer('honors_world_cup').notNull().default(0),
  honors_euros:            integer('honors_euros').notNull().default(0),
  honors_copa_america:     integer('honors_copa_america').notNull().default(0),
  honors_ballon_dor:       integer('honors_ballon_dor').notNull().default(0),
  honors_world_player:     integer('honors_world_player').notNull().default(0),
  honors_premier_league:   integer('honors_premier_league').notNull().default(0),
  honors_bundesliga:       integer('honors_bundesliga').notNull().default(0),
  honors_la_liga:          integer('honors_la_liga').notNull().default(0),
  honors_serie_a:          integer('honors_serie_a').notNull().default(0),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
  updated_at: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

export const football_roster = sqliteTable('football_roster', {
  qid:           text('qid').primaryKey(),
  name:          text('name').notNull(),
  name_norm:     text('name_norm').notNull(),
  surname_norm:  text('surname_norm').notNull(),
  // The article's own title, which disagrees with the label for 8.5% of
  // people and is sometimes the only correct one of the two.
  title_norm:         text('title_norm').notNull().default(''),
  title_surname_norm: text('title_surname_norm').notNull().default(''),
  wikipedia_url: text('wikipedia_url').unique(),
  sex:           text('sex'),
  born:          text('born'),
  nationality:   text('nationality'),
  refreshed_at:  text('refreshed_at').notNull().default(sql`(datetime('now'))`),
});

export const career_stints = sqliteTable('career_stints', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  footballer_id: integer('footballer_id').notNull().references(() => footballers.id, { onDelete: 'cascade' }),
  sort_order: integer('sort_order').notNull(),
  years: text('years').notNull(),
  club: text('club').notNull(),
  club_wikipedia_url: text('club_wikipedia_url'),
  apps: integer('apps'),
  goals: integer('goals'),
  stint_type: text('stint_type').notNull().default('senior'),
})

// Per-club-season league breakdown from the Wikipedia "Career statistics" table.
// Additive to career_stints; powers league-based games.
export const career_statistics = sqliteTable('career_statistics', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  footballer_id: integer('footballer_id').notNull().references(() => footballers.id, { onDelete: 'cascade' }),
  sort_order: integer('sort_order').notNull().default(0),
  club: text('club').notNull(),
  club_wikipedia_url: text('club_wikipedia_url'),
  season: text('season').notNull(),
  division: text('division'),
  league: text('league'),
  league_apps: integer('league_apps'),
  league_goals: integer('league_goals'),
  total_apps: integer('total_apps'),
  total_goals: integer('total_goals'),
})

export const days = sqliteTable('days', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const managers = sqliteTable('managers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  wikipedia_url: text('wikipedia_url').notNull().unique(),
  place_of_birth: text('place_of_birth'),
  born: text('born'),
  photo_url: text('photo_url'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
  updated_at: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

export const manager_career_stints = sqliteTable('manager_career_stints', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  manager_id: integer('manager_id').notNull().references(() => managers.id, { onDelete: 'cascade' }),
  sort_order: integer('sort_order').notNull(),
  years: text('years').notNull(),
  club: text('club').notNull(),
  apps: integer('apps'),
  goals: integer('goals'),
  stint_type: text('stint_type').notNull().default('managerial'),
})

export const manager_days = sqliteTable('manager_days', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  manager_id: integer('manager_id').references(() => managers.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const clubs = sqliteTable('clubs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull().unique(),
  wikipedia_url: text('wikipedia_url'),
  home_body: text('home_body'),
  home_leftarm: text('home_leftarm'),
  home_rightarm: text('home_rightarm'),
  home_shorts: text('home_shorts'),
  home_socks: text('home_socks'),
  home_pattern: text('home_pattern'),  // 'stripes' | 'hoops' | 'halves' | 'sash' | null (solid)
})

export const wsm_leaderboard = sqliteTable('wsm_leaderboard', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  player_name: text('player_name').notNull(),
  time_ms: integer('time_ms').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const wpm_leaderboard = sqliteTable('wpm_leaderboard', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  player_name: text('player_name').notNull(),
  time_ms: integer('time_ms').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const xi_matches = sqliteTable('xi_matches', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  wikipedia_url: text('wikipedia_url').notNull().unique(),
  year: integer('year').notNull(),
  competition: text('competition').notNull(),
  home_team: text('home_team').notNull(),
  away_team: text('away_team').notNull(),
  home_team_active: integer('home_team_active', { mode: 'boolean' }).notNull().default(true),
  away_team_active: integer('away_team_active', { mode: 'boolean' }).notNull().default(true),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const xi_players = sqliteTable('xi_players', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  match_id: integer('match_id').notNull().references(() => xi_matches.id, { onDelete: 'cascade' }),
  team: text('team').notNull(),
  name: text('name').notNull(),
  position: text('position').notNull(),
  squad_number: integer('squad_number'),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  club_at_time: text('club_at_time'),
  number_colour: text('number_colour'),  // hex override for squad number colour in the kit game
  available_in_kits: integer('available_in_kits', { mode: 'boolean' }).notNull().default(false),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const xi_schedule = sqliteTable('xi_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  match_id: integer('match_id').references(() => xi_matches.id, { onDelete: 'set null' }),
  team: text('team'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const xi_leaderboard = sqliteTable('xi_leaderboard', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  player_name: text('player_name').notNull(),
  score: integer('score').notNull(),
  total: integer('total').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

// Users for guessthelist.xyz — public players and admins (is_admin flag).
export const users = sqliteTable('users', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  email: text('email').notNull().unique(),
  password_hash: text('password_hash'),
  // Dead since migration 0125: superseded by user_identities, which holds a
  // row per provider instead of a column. Not read, not written; it survives
  // only because dropping an indexed column means rebuilding the table every
  // foreign key in this schema points at.
  google_id: text('google_id').unique(),
  is_admin: integer('is_admin', { mode: 'boolean' }).notNull().default(false),
  settings: text('settings').notNull().default('{}'),
  display_name: text('display_name'),
  avatar_url: text('avatar_url'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

// One row per way a person can prove they are themselves: a Google account, an
// Apple account, a password. One user may hold several. `subject` is the
// provider's own stable id, never the email — see migration 0125.
export const user_identities = sqliteTable('user_identities', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  user_id: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  provider: text('provider').notNull(),
  subject: text('subject').notNull(),
  email: text('email'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

// Transfer History game (transfermarkt-scraped league-season transfers).
// A window = one league-season; transfer_window_players = the selected transfers.
export const transfer_windows = sqliteTable('transfer_windows', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  league: text('league').notNull(),
  league_code: text('league_code').notNull(),
  season_id: integer('season_id').notNull(),
  season_label: text('season_label').notNull(),
  source_url: text('source_url').notNull().unique(),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const transfer_window_players = sqliteTable('transfer_window_players', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  window_id: integer('window_id').notNull().references(() => transfer_windows.id, { onDelete: 'cascade' }),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  player_name: text('player_name').notNull(),
  nationality: text('nationality'),
  position: text('position'),
  from_club: text('from_club').notNull(),
  from_club_wikipedia_url: text('from_club_wikipedia_url'),
  to_club: text('to_club').notNull(),
  to_club_wikipedia_url: text('to_club_wikipedia_url'),
  fee_text: text('fee_text'),
  fee_value: integer('fee_value'),
  sort_order: integer('sort_order').notNull().default(0),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const transfer_history_schedule = sqliteTable('transfer_history_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  window_id: integer('window_id').references(() => transfer_windows.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const competitions = sqliteTable('competitions', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  name: text('name').notNull(),
  wikipedia_url: text('wikipedia_url').notNull().unique(),
  player_of_season_id: integer('player_of_season_id').references(() => footballers.id, { onDelete: 'set null' }),
  manager_of_season_id: integer('manager_of_season_id').references(() => managers.id, { onDelete: 'set null' }),
  pfa_toty_match_id: integer('pfa_toty_match_id').references(() => xi_matches.id, { onDelete: 'set null' }),
  image_url: text('image_url'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const competition_top_scorers = sqliteTable('competition_top_scorers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  competition_id: integer('competition_id').notNull().references(() => competitions.id, { onDelete: 'cascade' }),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  club: text('club').notNull(),
  goals: integer('goals').notNull(),
  rank: integer('rank').notNull(),
})

export const competition_hat_tricks = sqliteTable('competition_hat_tricks', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  competition_id: integer('competition_id').notNull().references(() => competitions.id, { onDelete: 'cascade' }),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  for_club: text('for_club').notNull(),
  against_club: text('against_club').notNull(),
})

export const competition_top_assists = sqliteTable('competition_top_assists', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  competition_id: integer('competition_id').notNull().references(() => competitions.id, { onDelete: 'cascade' }),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  name: text('name').notNull(),
  club: text('club').notNull(),
  assists: integer('assists').notNull(),
  rank: integer('rank').notNull(),
})

export const top_scorers_schedule = sqliteTable('top_scorers_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  competition_id: integer('competition_id').references(() => competitions.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const top_scorers_leaderboard = sqliteTable('top_scorers_leaderboard', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  player_name: text('player_name').notNull(),
  score: integer('score').notNull(),
  total: integer('total').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type XiScheduleEntry = typeof xi_schedule.$inferSelect
export type XiLeaderboardEntry = typeof xi_leaderboard.$inferSelect

export type XiMatch = typeof xi_matches.$inferSelect
export type NewXiMatch = typeof xi_matches.$inferInsert
export type XiPlayer = typeof xi_players.$inferSelect
export type NewXiPlayer = typeof xi_players.$inferInsert

export type Club = typeof clubs.$inferSelect
export type WsmLeaderboardEntry = typeof wsm_leaderboard.$inferSelect
export type WpmLeaderboardEntry = typeof wpm_leaderboard.$inferSelect

export type Footballer = typeof footballers.$inferSelect
export type NewFootballer = typeof footballers.$inferInsert
export type CareerStint = typeof career_stints.$inferSelect
export type NewCareerStint = typeof career_stints.$inferInsert
export type CareerStatistic = typeof career_statistics.$inferSelect
export type NewCareerStatistic = typeof career_statistics.$inferInsert
export type Day = typeof days.$inferSelect
export type Manager = typeof managers.$inferSelect
export type NewManager = typeof managers.$inferInsert
export type ManagerCareerStint = typeof manager_career_stints.$inferSelect
export type ManagerDay = typeof manager_days.$inferSelect

export const sop_schedule = sqliteTable('sop_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const sop_leaderboard = sqliteTable('sop_leaderboard', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  player_name: text('player_name').notNull(),
  score: integer('score').notNull(),
  total: integer('total').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const two_clubs_schedule = sqliteTable('two_clubs_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  club_a: text('club_a').notNull(),
  club_b: text('club_b').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const two_clubs_enabled_pairs = sqliteTable('two_clubs_enabled_pairs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club_a: text('club_a').notNull(),
  club_b: text('club_b').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type TopScorersScheduleEntry = typeof top_scorers_schedule.$inferSelect
export type TopScorersLeaderboardEntry = typeof top_scorers_leaderboard.$inferSelect
export type SopScheduleEntry = typeof sop_schedule.$inferSelect
export type SopLeaderboardEntry = typeof sop_leaderboard.$inferSelect
export type TwoClubsEnabledPair = typeof two_clubs_enabled_pairs.$inferSelect
export type TwoClubsScheduleEntry = typeof two_clubs_schedule.$inferSelect

export const three_clubs_schedule = sqliteTable('three_clubs_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  club_a: text('club_a').notNull(),
  club_b: text('club_b').notNull(),
  club_c: text('club_c').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const three_clubs_enabled_trios = sqliteTable('three_clubs_enabled_trios', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club_a: text('club_a').notNull(),
  club_b: text('club_b').notNull(),
  club_c: text('club_c').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type ThreeClubsEnabledTrio = typeof three_clubs_enabled_trios.$inferSelect
export type ThreeClubsScheduleEntry = typeof three_clubs_schedule.$inferSelect

export type Competition = typeof competitions.$inferSelect
export type NewCompetition = typeof competitions.$inferInsert
export type CompetitionTopScorer = typeof competition_top_scorers.$inferSelect
export type CompetitionHatTrick = typeof competition_hat_tricks.$inferSelect
export type CompetitionTopAssist = typeof competition_top_assists.$inferSelect

export const ballon_dors = sqliteTable('ballon_dors', {
  id:            integer('id').primaryKey({ autoIncrement: true }),
  year:          integer('year').notNull().unique(),
  wikipedia_url: text('wikipedia_url').notNull().unique(),
  created_at:    text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const ballon_dor_players = sqliteTable('ballon_dor_players', {
  id:            integer('id').primaryKey({ autoIncrement: true }),
  ballon_dor_id: integer('ballon_dor_id').notNull().references(() => ballon_dors.id, { onDelete: 'cascade' }),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  name:          text('name').notNull(),
  nationality:   text('nationality'),
  club:          text('club').notNull(),
  points:        integer('points'),
  rank:          integer('rank').notNull(),
  wikipedia_url: text('wikipedia_url'),
})

export const ballon_dor_schedule = sqliteTable('ballon_dor_schedule', {
  id:            integer('id').primaryKey({ autoIncrement: true }),
  date:          text('date').notNull().unique(),
  ballon_dor_id: integer('ballon_dor_id').references(() => ballon_dors.id, { onDelete: 'set null' }),
  created_at:    text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type BallonDor = typeof ballon_dors.$inferSelect
export type BallonDorPlayer = typeof ballon_dor_players.$inferSelect
export type BallonDorScheduleEntry = typeof ballon_dor_schedule.$inferSelect

export const world_cup_squads = sqliteTable('world_cup_squads', {
  id:            integer('id').primaryKey({ autoIncrement: true }),
  year:          integer('year').notNull(),
  team:          text('team').notNull(),
  wikipedia_url: text('wikipedia_url').notNull(),
  created_at:    text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const world_cup_squad_players = sqliteTable('world_cup_squad_players', {
  id:            integer('id').primaryKey({ autoIncrement: true }),
  squad_id:      integer('squad_id').notNull().references(() => world_cup_squads.id, { onDelete: 'cascade' }),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  shirt_number:  integer('shirt_number'),
  position:      text('position'),
  name:          text('name').notNull(),
  club:          text('club').notNull(),
  nationality:   text('nationality'),
  wikipedia_url: text('wikipedia_url'),
})

export const world_cup_schedule = sqliteTable('world_cup_schedule', {
  id:         integer('id').primaryKey({ autoIncrement: true }),
  date:       text('date').notNull().unique(),
  squad_id:   integer('squad_id').references(() => world_cup_squads.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type WorldCupSquad = typeof world_cup_squads.$inferSelect
export type WorldCupSquadPlayer = typeof world_cup_squad_players.$inferSelect
export type WorldCupScheduleEntry = typeof world_cup_schedule.$inferSelect

export const nationals_enabled_combos = sqliteTable('nationals_enabled_combos', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  nationality: text('nationality').notNull(),
  club: text('club').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const nationals_schedule = sqliteTable('nationals_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  nationality: text('nationality').notNull(),
  club: text('club').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type NationalsEnabledCombo = typeof nationals_enabled_combos.$inferSelect
export type NationalsScheduleEntry = typeof nationals_schedule.$inferSelect

// Only Player game: a curated list (the source of truth) of the single player of a
// nationality to have played for a club. The admin edits entries + links the answer
// player to a footballer; the schedule points at an entry.
export const only_player_entries = sqliteTable('only_player_entries', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  nationality: text('nationality').notNull(),
  club: text('club').notNull(),
  player_name: text('player_name').notNull(),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  period: text('period'),
  status: text('status'),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
  sort_order: integer('sort_order').notNull().default(0),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const only_player_schedule = sqliteTable('only_player_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  entry_id: integer('entry_id').references(() => only_player_entries.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type OnlyPlayerEntry = typeof only_player_entries.$inferSelect
export type OnlyPlayerScheduleEntry = typeof only_player_schedule.$inferSelect

export const club_legends_enabled_clubs = sqliteTable('club_legends_enabled_clubs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club: text('club').notNull().unique(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const club_legends_schedule = sqliteTable('club_legends_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  club: text('club').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type ClubLegendsEnabledClub = typeof club_legends_enabled_clubs.$inferSelect
export type ClubLegendsScheduleEntry = typeof club_legends_schedule.$inferSelect

export const club_marksman_enabled_clubs = sqliteTable('club_marksman_enabled_clubs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club: text('club').notNull().unique(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const club_marksman_schedule = sqliteTable('club_marksman_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  club: text('club').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type ClubMarksmanEnabledClub = typeof club_marksman_enabled_clubs.$inferSelect
export type ClubMarksmanScheduleEntry = typeof club_marksman_schedule.$inferSelect

// Foreigners In England game.
export const foreigners_enabled_countries = sqliteTable('foreigners_enabled_countries', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  nationality: text('nationality').notNull().unique(),
  round_size: integer('round_size').notNull().default(5),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const foreigners_schedule = sqliteTable('foreigners_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  nationality: text('nationality').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const transfers_enabled_pairs = sqliteTable('transfers_enabled_pairs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  from_club: text('from_club').notNull(),
  to_club: text('to_club').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const transfers_schedule = sqliteTable('transfers_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  from_club: text('from_club').notNull(),
  to_club: text('to_club').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type TransfersEnabledPair = typeof transfers_enabled_pairs.$inferSelect
export type TransfersScheduleEntry = typeof transfers_schedule.$inferSelect

// Global key/value app metadata (e.g. last_rescrape = the date of the last full
// player rescrape).
export const app_meta = sqliteTable('app_meta', {
  key: text('key').primaryKey(),
  value: text('value').notNull(),
})

// ── Random Lists game ─────────────────────────────────────────────────────────
// Per-list admin config: how many to guess (target) + whether it can be
// scheduled. The lists themselves are static config in services/randomLists.ts.
export const random_lists_config = sqliteTable('random_lists_config', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  list_id: text('list_id').notNull().unique(),
  target: integer('target'),
  enabled: integer('enabled').notNull().default(1),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const random_lists_schedule = sqliteTable('random_lists_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  list_id: text('list_id').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type RandomListsConfig = typeof random_lists_config.$inferSelect
export type RandomListsScheduleEntry = typeof random_lists_schedule.$inferSelect

// Per-user game progress — one opaque JSON blob per (user, localStorage game key),
// mirroring the browser's localStorage so progress survives iOS Safari's 7-day
// storage eviction and follows the account across devices.
export const user_game_progress = sqliteTable('user_game_progress', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  user_id: integer('user_id').notNull().references(() => users.id),
  game_key: text('game_key').notNull(),
  data: text('data').notNull(),
  updated_at: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

export type UserGameProgress = typeof user_game_progress.$inferSelect

// Record Signings game (transfermarkt-scraped club record signings). A round =
// one club; record_signings_players = the club's top signings (by fee).
export const record_signings_clubs = sqliteTable('record_signings_clubs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club: text('club').notNull(),
  club_wikipedia_url: text('club_wikipedia_url'),
  source_url: text('source_url').notNull().unique(),
  transfermarkt_id: text('transfermarkt_id'),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const record_signings_players = sqliteTable('record_signings_players', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club_id: integer('club_id').notNull().references(() => record_signings_clubs.id, { onDelete: 'cascade' }),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  player_name: text('player_name').notNull(),
  nationality: text('nationality'),
  position: text('position'),
  from_club: text('from_club').notNull(),
  from_club_wikipedia_url: text('from_club_wikipedia_url'),
  fee_text: text('fee_text'),
  fee_value: integer('fee_value'),
  season_label: text('season_label'),
  sort_order: integer('sort_order').notNull().default(0),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const record_signings_schedule = sqliteTable('record_signings_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  club_id: integer('club_id').references(() => record_signings_clubs.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type RecordSigningsClub = typeof record_signings_clubs.$inferSelect
export type RecordSigningsPlayer = typeof record_signings_players.$inferSelect

// Record Sales game (transfermarkt-scraped club record departures). A round =
// one club; record_sales_players = the club's biggest sales (by fee). Mirrors
// the Record Signings trio; `from_club` here holds the buying club (who they joined).
export const record_sales_clubs = sqliteTable('record_sales_clubs', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club: text('club').notNull(),
  club_wikipedia_url: text('club_wikipedia_url'),
  source_url: text('source_url').notNull().unique(),
  transfermarkt_id: text('transfermarkt_id'),
  active: integer('active', { mode: 'boolean' }).notNull().default(true),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const record_sales_players = sqliteTable('record_sales_players', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club_id: integer('club_id').notNull().references(() => record_sales_clubs.id, { onDelete: 'cascade' }),
  footballer_id: integer('footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  player_name: text('player_name').notNull(),
  nationality: text('nationality'),
  position: text('position'),
  from_club: text('from_club').notNull(),
  from_club_wikipedia_url: text('from_club_wikipedia_url'),
  fee_text: text('fee_text'),
  fee_value: integer('fee_value'),
  season_label: text('season_label'),
  sort_order: integer('sort_order').notNull().default(0),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const record_sales_schedule = sqliteTable('record_sales_schedule', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  date: text('date').notNull().unique(),
  club_id: integer('club_id').references(() => record_sales_clubs.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type RecordSalesClub = typeof record_sales_clubs.$inferSelect
export type RecordSalesPlayer = typeof record_sales_players.$inferSelect

export const club_seasons = sqliteTable('club_seasons', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club: text('club').notNull(),
  season: text('season').notNull(),
  season_year: integer('season_year').notNull(),
  division_raw: text('division_raw').notNull(),
  league: text('league').notNull(),
  source_url: text('source_url'),
  scraped_at: text('scraped_at').notNull().default(sql`(datetime('now'))`),
})

export type ClubSeason = typeof club_seasons.$inferSelect

// Who wore which shirt. See migrations/0137_squad_numbers.sql — the number
// lives only on the club's season article, never on the player's own.
export const squad_numbers = sqliteTable('squad_numbers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  club: text('club').notNull(),
  season: text('season').notNull(),
  season_year: integer('season_year').notNull(),
  number: integer('number').notNull(),
  player_name: text('player_name').notNull(),
  player_url: text('player_url'),
  player_url_alt: text('player_url_alt'),
  source_url: text('source_url'),
})

// Which club-seasons have been fetched, so a round can prove its run of
// seasons is unbroken before it offers an ordered board.
export const squad_number_checks = sqliteTable('squad_number_checks', {
  club: text('club').notNull(),
  season_year: integer('season_year').notNull(),
  checked_at: text('checked_at').notNull(),
  players_found: integer('players_found').notNull(),
  error: text('error'),
})

export type SquadNumber = typeof squad_numbers.$inferSelect

// Native-app sessions. Only the SHA-256 of a refresh token is ever stored; see
// migrations/0086_auth_refresh_tokens.sql for the rotation/replay rules.
export const auth_refresh_tokens = sqliteTable('auth_refresh_tokens', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  user_id: integer('user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  token_hash: text('token_hash').notNull().unique(),
  device_label: text('device_label'),
  platform: text('platform'),
  last_used_at: text('last_used_at'),
  revoked_at: text('revoked_at'),
  expires_at: text('expires_at').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export type AuthRefreshToken = typeof auth_refresh_tokens.$inferSelect

// ── Multiplayer rooms ────────────────────────────────────────────────────────
// See migrations 0087-0089 for the invariants: state_version is the sync
// primitive, a frozen round instance is never recomputed, and game_events is
// the board track of the recorded video.

export const game_rooms = sqliteTable('game_rooms', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  code: text('code').notNull().unique(),
  livekit_room: text('livekit_room').notNull().unique(),
  host_user_id: integer('host_user_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  name: text('name'),
  status: text('status').notNull().default('lobby'),
  max_players: integer('max_players').notNull().default(4),
  state_version: integer('state_version').notNull().default(0),
  // Set once, at creation, and never changed: with it off nobody dials
  // LiveKit at all. See 0114_rooms_without_video.sql.
  video_enabled: integer('video_enabled').notNull().default(1),
  // 'collaborate' | 'turns', and wrong answers per round (null: unlimited).
  // See 0150_game_mode_and_lives.sql.
  mode: text('mode').notNull().default('collaborate'),
  lives: integer('lives'),
  born_from: integer('born_from'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
  ended_at: text('ended_at'),
})

export const game_participants = sqliteTable('game_participants', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  room_id: integer('room_id').notNull().references(() => game_rooms.id, { onDelete: 'cascade' }),
  user_id: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  display_name: text('display_name').notNull(),
  role: text('role').notNull().default('player'),
  slot: integer('slot').notNull(),
  platform: text('platform'),
  joined_at: text('joined_at').notNull().default(sql`(datetime('now'))`),
  left_at: text('left_at'),
})

export const game_round_instances = sqliteTable('game_round_instances', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  room_id: integer('room_id').notNull().references(() => game_rooms.id, { onDelete: 'cascade' }),
  round_id: integer('round_id').notNull(),
  seq: integer('seq').notNull(),
  type: text('type').notNull(),
  params_json: text('params_json').notNull(),
  metric: text('metric').notNull(),
  title: text('title').notNull(),
  ordered: integer('ordered', { mode: 'boolean' }).notNull(),
  target: integer('target').notNull().default(10),
  implied_clues: text('implied_clues').notNull().default('[]'),
  status: text('status').notNull().default('pending'),
  started_at_ms: integer('started_at_ms'),
  ended_at_ms: integer('ended_at_ms'),
  turn_participant_id: integer('turn_participant_id'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const game_round_answers = sqliteTable('game_round_answers', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  instance_id: integer('instance_id').notNull().references(() => game_round_instances.id, { onDelete: 'cascade' }),
  rank: integer('rank').notNull(),
  on_board: integer('on_board', { mode: 'boolean' }).notNull(),
  footballer_id: integer('footballer_id'),
  name: text('name').notNull(),
  name_norm: text('name_norm').notNull(),
  surname_norm: text('surname_norm').notNull(),
  nationality: text('nationality'),
  photo_url: text('photo_url'),
  value: integer('value').notNull(),
  unit: text('unit'),
  // JSON array of other names this answer is accepted under, and how the
  // number should read on the badge — both see 0098.
  aliases: text('aliases'),
  display: text('display'),
  clue_json: text('clue_json'),
  found_at_ms: integer('found_at_ms'),
  found_by_participant_id: integer('found_by_participant_id').references(() => game_participants.id, { onDelete: 'set null' }),
  /// This name was not in the database until somebody said it. See 0136.
  discovered: integer('discovered').notNull().default(0),
})

export const game_guesses = sqliteTable('game_guesses', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  instance_id: integer('instance_id').notNull().references(() => game_round_instances.id, { onDelete: 'cascade' }),
  participant_id: integer('participant_id').notNull().references(() => game_participants.id, { onDelete: 'cascade' }),
  client_guess_id: text('client_guess_id').notNull(),
  raw: text('raw').notNull(),
  raw_norm: text('raw_norm').notNull(),
  verdict: text('verdict').notNull(),
  matched_rank: integer('matched_rank'),
  t_ms: integer('t_ms').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const game_guess_reviews = sqliteTable('game_guess_reviews', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  instance_id: integer('instance_id').notNull().references(() => game_round_instances.id, { onDelete: 'cascade' }),
  raw: text('raw').notNull(),
  raw_norm: text('raw_norm').notNull(),
  status: text('status').notNull().default('pending'),
  /// Why the lookup ended as it did. Null when nothing went wrong. See 0135.
  reason: text('reason'),
  resolved_footballer_id: integer('resolved_footballer_id').references(() => footballers.id, { onDelete: 'set null' }),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const game_events = sqliteTable('game_events', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  instance_id: integer('instance_id').notNull().references(() => game_round_instances.id, { onDelete: 'cascade' }),
  seq: integer('seq').notNull(),
  t_ms: integer('t_ms').notNull(),
  type: text('type').notNull(),
  actor_participant_id: integer('actor_participant_id').references(() => game_participants.id, { onDelete: 'set null' }),
  payload: text('payload').notNull().default('{}'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const game_messages = sqliteTable('game_messages', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  room_id: integer('room_id').notNull().references(() => game_rooms.id, { onDelete: 'cascade' }),
  participant_id: integer('participant_id').references(() => game_participants.id, { onDelete: 'set null' }),
  display_name: text('display_name').notNull(),
  client_message_id: text('client_message_id').notNull(),
  body: text('body').notNull(),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
})

export const push_devices = sqliteTable('push_devices', {
  id: integer('id').primaryKey({ autoIncrement: true }),
  platform: text('platform').notNull(),
  token: text('token').notNull(),
  secret: text('secret').notNull(),
  user_id: integer('user_id').references(() => users.id, { onDelete: 'set null' }),
  display_name: text('display_name'),
  apns_env: text('apns_env'),
  muted: integer('muted').notNull().default(0),
  disabled_at: text('disabled_at'),
  last_push_at: text('last_push_at'),
  created_at: text('created_at').notNull().default(sql`(datetime('now'))`),
  updated_at: text('updated_at').notNull().default(sql`(datetime('now'))`),
})

export type GameRoom = typeof game_rooms.$inferSelect
export type GameMessage = typeof game_messages.$inferSelect
export type GameParticipant = typeof game_participants.$inferSelect
export type GameRoundInstance = typeof game_round_instances.$inferSelect
export type GameRoundAnswer = typeof game_round_answers.$inferSelect
export type GameGuess = typeof game_guesses.$inferSelect
export type GameEvent = typeof game_events.$inferSelect
export type PushDevice = typeof push_devices.$inferSelect
