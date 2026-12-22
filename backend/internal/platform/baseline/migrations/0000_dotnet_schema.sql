-- Baseline: every table the removed .NET backend created with its EF Core
-- migrations, exactly as they stood before the first Go migration
-- (identity/0001_teachers). Generated from pg_dump --schema-only of the live
-- database with the Go migrations' changes taken out; the services' own
-- migrations then run on top unchanged.
--
-- Runs only on an empty database. On a database that already has these
-- tables (public.families exists), it's recorded in schema_migrations
-- without running: see migrate.ApplyBaseline. Never edit it; change the
-- schema with a new migration in the owning service.

CREATE TABLE public.admins (
    id uuid NOT NULL,
    full_name text NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid
);

CREATE TABLE public.book_authors (
    id uuid NOT NULL,
    book_id uuid NOT NULL,
    name text NOT NULL,
    bio text NOT NULL,
    gender text NOT NULL,
    photo_image_id uuid,
    sort_order integer NOT NULL
);

CREATE TABLE public.book_images (
    id uuid NOT NULL,
    content_type text NOT NULL,
    data bytea NOT NULL,
    created_at timestamp with time zone NOT NULL
);

CREATE TABLE public.book_store_links (
    id uuid NOT NULL,
    book_id uuid NOT NULL,
    name text NOT NULL,
    url text NOT NULL,
    sort_order integer NOT NULL
);

CREATE TABLE public.books (
    id uuid NOT NULL,
    title text NOT NULL,
    category text NOT NULL,
    age_range text NOT NULL,
    page_count integer NOT NULL,
    price_azn numeric(10,2) NOT NULL,
    about text NOT NULL,
    quote text NOT NULL,
    isbn text,
    back_scene text NOT NULL,
    sort_order integer NOT NULL,
    author_name text NOT NULL,
    author_bio text NOT NULL,
    author_gender text NOT NULL,
    cover_image_id uuid NOT NULL,
    back_cover_image_id uuid,
    author_photo_image_id uuid,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    show_barcode boolean DEFAULT true NOT NULL,
    show_quote boolean DEFAULT true NOT NULL
);

CREATE TABLE public.child_profile_change_requests (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    new_name text NOT NULL,
    new_avatar_emoji text NOT NULL,
    status text NOT NULL,
    requested_at timestamp with time zone NOT NULL,
    resolved_at timestamp with time zone
);

CREATE TABLE public.children (
    id uuid NOT NULL,
    family_id uuid NOT NULL,
    name text NOT NULL,
    avatar_emoji text NOT NULL,
    gender text NOT NULL,
    date_of_birth date NOT NULL,
    city text NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    pin_hash text
);

CREATE TABLE public.comment_likes (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    comment_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL
);

CREATE TABLE public.contact_messages (
    id uuid NOT NULL,
    full_name character varying(100) NOT NULL,
    email character varying(200) NOT NULL,
    topic character varying(20) NOT NULL,
    message character varying(2000) NOT NULL,
    created_at timestamp with time zone NOT NULL,
    read_at timestamp with time zone,
    organization character varying(150)
);

CREATE TABLE public.donation_campaigns (
    id uuid NOT NULL,
    title text NOT NULL,
    sponsor text,
    xp_cost integer NOT NULL,
    azn_amount numeric NOT NULL,
    icon text NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    partner_id uuid
);

CREATE TABLE public.families (
    id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid
);

CREATE TABLE public.focus_sessions (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    started_at timestamp with time zone NOT NULL,
    locked_until timestamp with time zone NOT NULL,
    minutes integer NOT NULL,
    trigger_reason text NOT NULL
);

CREATE TABLE public.game_results (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    game_id uuid NOT NULL,
    score integer NOT NULL,
    played_at timestamp with time zone NOT NULL
);

CREATE TABLE public.games (
    id uuid NOT NULL,
    slug text NOT NULL,
    title text NOT NULL,
    icon text NOT NULL,
    axis text NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid
);

CREATE TABLE public.habit_categories (
    id uuid NOT NULL,
    key text NOT NULL,
    title text NOT NULL,
    icon text NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid
);

CREATE TABLE public.habit_completions (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    task_id uuid NOT NULL,
    log_date date NOT NULL,
    completed_at timestamp with time zone NOT NULL
);

CREATE TABLE public.habit_task_assignments (
    task_id uuid NOT NULL,
    child_id uuid NOT NULL
);

CREATE TABLE public.habit_tasks (
    id uuid NOT NULL,
    category_id uuid NOT NULL,
    title text NOT NULL,
    note text,
    xp_value integer NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    family_id uuid
);

CREATE TABLE public.parents (
    id uuid NOT NULL,
    family_id uuid NOT NULL,
    full_name text NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    pin_hash text NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid
);

CREATE TABLE public.partners (
    id uuid NOT NULL,
    name text NOT NULL,
    email text NOT NULL,
    password_hash text NOT NULL,
    created_at timestamp with time zone NOT NULL
);

CREATE TABLE public.password_reset_tokens (
    id uuid NOT NULL,
    parent_id uuid NOT NULL,
    token_hash text NOT NULL,
    expires_at timestamp with time zone NOT NULL,
    used_at timestamp with time zone,
    created_at timestamp with time zone NOT NULL
);

CREATE TABLE public.playlists (
    id uuid NOT NULL,
    youtube_playlist_id text,
    title text NOT NULL,
    audience text NOT NULL,
    description text,
    color_from text NOT NULL,
    color_to text NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid
);

CREATE TABLE public.post_likes (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    post_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL
);

CREATE TABLE public.reward_proposal_events (
    id uuid NOT NULL,
    proposal_id uuid NOT NULL,
    event_type text NOT NULL,
    actor_type text NOT NULL,
    actor_id uuid NOT NULL,
    note text,
    occurred_at timestamp with time zone NOT NULL
);

CREATE TABLE public.reward_proposals (
    id uuid NOT NULL,
    partner_id uuid NOT NULL,
    title text NOT NULL,
    description text,
    cost_xp integer NOT NULL,
    icon text NOT NULL,
    status text NOT NULL,
    published_reward_id uuid,
    created_at timestamp with time zone NOT NULL,
    updated_at timestamp with time zone NOT NULL
);

CREATE TABLE public.reward_redemptions (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    reward_id uuid NOT NULL,
    approved_by_parent_id uuid,
    status text NOT NULL,
    redeemed_at timestamp with time zone NOT NULL
);

CREATE TABLE public.rewards (
    id uuid NOT NULL,
    title text NOT NULL,
    description text,
    cost_xp integer NOT NULL,
    sponsor text,
    icon text NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    partner_id uuid
);

CREATE TABLE public.screen_time_entries (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    date date NOT NULL,
    total_seconds integer NOT NULL
);

CREATE TABLE public.social_comments (
    id uuid NOT NULL,
    post_id uuid NOT NULL,
    child_id uuid NOT NULL,
    parent_comment_id uuid,
    body text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid
);

CREATE TABLE public.social_posts (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    handle text NOT NULL,
    avatar_emoji text NOT NULL,
    caption text NOT NULL,
    media_emoji text,
    created_at timestamp with time zone NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    approval_status text DEFAULT 'approved'::text NOT NULL
);

CREATE TABLE public.videos (
    id uuid NOT NULL,
    playlist_id uuid,
    youtube_video_id text NOT NULL,
    title text NOT NULL,
    duration_seconds integer NOT NULL,
    is_deleted boolean NOT NULL,
    deleted_at timestamp with time zone,
    deleted_by uuid,
    sort_order integer DEFAULT 0 NOT NULL,
    audience text DEFAULT ''::text NOT NULL
);

CREATE TABLE public.vouchers (
    id uuid NOT NULL,
    code text NOT NULL,
    child_id uuid NOT NULL,
    partner_id uuid NOT NULL,
    source_type text NOT NULL,
    source_id uuid NOT NULL,
    title text NOT NULL,
    status text NOT NULL,
    created_at timestamp with time zone NOT NULL,
    fulfilled_at timestamp with time zone
);

CREATE TABLE public.wallet_transactions (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    title text NOT NULL,
    direction text NOT NULL,
    amount_azn numeric NOT NULL,
    source_type text NOT NULL,
    source_id uuid NOT NULL,
    occurred_at timestamp with time zone NOT NULL
);

CREATE TABLE public.watch_progresses (
    id uuid NOT NULL,
    child_id uuid,
    parent_id uuid,
    video_id uuid NOT NULL,
    watched_pct integer NOT NULL,
    updated_at timestamp with time zone NOT NULL,
    CONSTRAINT "CK_watch_progress_exactly_one_viewer" CHECK (((child_id IS NOT NULL) <> (parent_id IS NOT NULL)))
);

CREATE TABLE public.xp_transactions (
    id uuid NOT NULL,
    child_id uuid NOT NULL,
    amount integer NOT NULL,
    reason text NOT NULL,
    source_type text NOT NULL,
    source_id uuid NOT NULL,
    created_at timestamp with time zone NOT NULL
);

ALTER TABLE ONLY public.admins
    ADD CONSTRAINT pk_admins PRIMARY KEY (id);

ALTER TABLE ONLY public.book_authors
    ADD CONSTRAINT pk_book_authors PRIMARY KEY (id);

ALTER TABLE ONLY public.book_images
    ADD CONSTRAINT pk_book_images PRIMARY KEY (id);

ALTER TABLE ONLY public.book_store_links
    ADD CONSTRAINT pk_book_store_links PRIMARY KEY (id);

ALTER TABLE ONLY public.books
    ADD CONSTRAINT pk_books PRIMARY KEY (id);

ALTER TABLE ONLY public.child_profile_change_requests
    ADD CONSTRAINT pk_child_profile_change_requests PRIMARY KEY (id);

ALTER TABLE ONLY public.children
    ADD CONSTRAINT pk_children PRIMARY KEY (id);

ALTER TABLE ONLY public.comment_likes
    ADD CONSTRAINT pk_comment_likes PRIMARY KEY (id);

ALTER TABLE ONLY public.contact_messages
    ADD CONSTRAINT pk_contact_messages PRIMARY KEY (id);

ALTER TABLE ONLY public.donation_campaigns
    ADD CONSTRAINT pk_donation_campaigns PRIMARY KEY (id);

ALTER TABLE ONLY public.families
    ADD CONSTRAINT pk_families PRIMARY KEY (id);

ALTER TABLE ONLY public.focus_sessions
    ADD CONSTRAINT pk_focus_sessions PRIMARY KEY (id);

ALTER TABLE ONLY public.game_results
    ADD CONSTRAINT pk_game_results PRIMARY KEY (id);

ALTER TABLE ONLY public.games
    ADD CONSTRAINT pk_games PRIMARY KEY (id);

ALTER TABLE ONLY public.habit_categories
    ADD CONSTRAINT pk_habit_categories PRIMARY KEY (id);

ALTER TABLE ONLY public.habit_completions
    ADD CONSTRAINT pk_habit_completions PRIMARY KEY (id);

ALTER TABLE ONLY public.habit_task_assignments
    ADD CONSTRAINT pk_habit_task_assignments PRIMARY KEY (task_id, child_id);

ALTER TABLE ONLY public.habit_tasks
    ADD CONSTRAINT pk_habit_tasks PRIMARY KEY (id);

ALTER TABLE ONLY public.parents
    ADD CONSTRAINT pk_parents PRIMARY KEY (id);

ALTER TABLE ONLY public.partners
    ADD CONSTRAINT pk_partners PRIMARY KEY (id);

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT pk_password_reset_tokens PRIMARY KEY (id);

ALTER TABLE ONLY public.playlists
    ADD CONSTRAINT pk_playlists PRIMARY KEY (id);

ALTER TABLE ONLY public.post_likes
    ADD CONSTRAINT pk_post_likes PRIMARY KEY (id);

ALTER TABLE ONLY public.reward_proposal_events
    ADD CONSTRAINT pk_reward_proposal_events PRIMARY KEY (id);

ALTER TABLE ONLY public.reward_proposals
    ADD CONSTRAINT pk_reward_proposals PRIMARY KEY (id);

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT pk_reward_redemptions PRIMARY KEY (id);

ALTER TABLE ONLY public.rewards
    ADD CONSTRAINT pk_rewards PRIMARY KEY (id);

ALTER TABLE ONLY public.screen_time_entries
    ADD CONSTRAINT pk_screen_time_entries PRIMARY KEY (id);

ALTER TABLE ONLY public.social_comments
    ADD CONSTRAINT pk_social_comments PRIMARY KEY (id);

ALTER TABLE ONLY public.social_posts
    ADD CONSTRAINT pk_social_posts PRIMARY KEY (id);

ALTER TABLE ONLY public.videos
    ADD CONSTRAINT pk_videos PRIMARY KEY (id);

ALTER TABLE ONLY public.vouchers
    ADD CONSTRAINT pk_vouchers PRIMARY KEY (id);

ALTER TABLE ONLY public.wallet_transactions
    ADD CONSTRAINT pk_wallet_transactions PRIMARY KEY (id);

ALTER TABLE ONLY public.watch_progresses
    ADD CONSTRAINT pk_watch_progresses PRIMARY KEY (id);

ALTER TABLE ONLY public.xp_transactions
    ADD CONSTRAINT pk_xp_transactions PRIMARY KEY (id);

CREATE INDEX ix_admins_deleted_by ON public.admins USING btree (deleted_by);

CREATE INDEX ix_book_authors_book_id ON public.book_authors USING btree (book_id);

CREATE INDEX ix_book_authors_photo_image_id ON public.book_authors USING btree (photo_image_id);

CREATE INDEX ix_book_store_links_book_id ON public.book_store_links USING btree (book_id);

CREATE INDEX ix_books_author_photo_image_id ON public.books USING btree (author_photo_image_id);

CREATE INDEX ix_books_back_cover_image_id ON public.books USING btree (back_cover_image_id);

CREATE INDEX ix_books_cover_image_id ON public.books USING btree (cover_image_id);

CREATE INDEX ix_books_deleted_by ON public.books USING btree (deleted_by);

CREATE INDEX ix_child_profile_change_requests_child_id ON public.child_profile_change_requests USING btree (child_id);

CREATE INDEX ix_children_deleted_by ON public.children USING btree (deleted_by);

CREATE INDEX ix_children_family_id ON public.children USING btree (family_id);

CREATE INDEX ix_comment_likes_child_id ON public.comment_likes USING btree (child_id);

CREATE INDEX ix_comment_likes_comment_id ON public.comment_likes USING btree (comment_id);

CREATE INDEX ix_contact_messages_created_at ON public.contact_messages USING btree (created_at);

CREATE INDEX ix_donation_campaigns_deleted_by ON public.donation_campaigns USING btree (deleted_by);

CREATE INDEX ix_donation_campaigns_partner_id ON public.donation_campaigns USING btree (partner_id);

CREATE INDEX ix_families_deleted_by ON public.families USING btree (deleted_by);

CREATE INDEX ix_focus_sessions_child_id ON public.focus_sessions USING btree (child_id);

CREATE INDEX ix_game_results_child_id ON public.game_results USING btree (child_id);

CREATE INDEX ix_game_results_game_id ON public.game_results USING btree (game_id);

CREATE INDEX ix_games_deleted_by ON public.games USING btree (deleted_by);

CREATE INDEX ix_habit_categories_deleted_by ON public.habit_categories USING btree (deleted_by);

CREATE INDEX ix_habit_completions_child_id ON public.habit_completions USING btree (child_id);

CREATE INDEX ix_habit_completions_task_id ON public.habit_completions USING btree (task_id);

CREATE INDEX ix_habit_task_assignments_child_id ON public.habit_task_assignments USING btree (child_id);

CREATE INDEX ix_habit_tasks_category_id ON public.habit_tasks USING btree (category_id);

CREATE INDEX ix_habit_tasks_deleted_by ON public.habit_tasks USING btree (deleted_by);

CREATE INDEX ix_parents_deleted_by ON public.parents USING btree (deleted_by);

CREATE INDEX ix_parents_family_id ON public.parents USING btree (family_id);

CREATE INDEX ix_password_reset_tokens_parent_id ON public.password_reset_tokens USING btree (parent_id);

CREATE INDEX ix_playlists_deleted_by ON public.playlists USING btree (deleted_by);

CREATE INDEX ix_post_likes_child_id ON public.post_likes USING btree (child_id);

CREATE INDEX ix_post_likes_post_id ON public.post_likes USING btree (post_id);

CREATE INDEX ix_reward_proposal_events_proposal_id ON public.reward_proposal_events USING btree (proposal_id);

CREATE INDEX ix_reward_proposals_partner_id ON public.reward_proposals USING btree (partner_id);

CREATE INDEX ix_reward_proposals_published_reward_id ON public.reward_proposals USING btree (published_reward_id);

CREATE INDEX ix_reward_redemptions_approved_by_parent_id ON public.reward_redemptions USING btree (approved_by_parent_id);

CREATE INDEX ix_reward_redemptions_child_id ON public.reward_redemptions USING btree (child_id);

CREATE INDEX ix_reward_redemptions_reward_id ON public.reward_redemptions USING btree (reward_id);

CREATE INDEX ix_rewards_deleted_by ON public.rewards USING btree (deleted_by);

CREATE INDEX ix_rewards_partner_id ON public.rewards USING btree (partner_id);

CREATE INDEX ix_screen_time_entries_child_id ON public.screen_time_entries USING btree (child_id);

CREATE INDEX ix_social_comments_child_id ON public.social_comments USING btree (child_id);

CREATE INDEX ix_social_comments_deleted_by ON public.social_comments USING btree (deleted_by);

CREATE INDEX ix_social_comments_parent_comment_id ON public.social_comments USING btree (parent_comment_id);

CREATE INDEX ix_social_comments_post_id ON public.social_comments USING btree (post_id);

CREATE INDEX ix_social_posts_child_id ON public.social_posts USING btree (child_id);

CREATE INDEX ix_social_posts_deleted_by ON public.social_posts USING btree (deleted_by);

CREATE INDEX ix_videos_deleted_by ON public.videos USING btree (deleted_by);

CREATE INDEX ix_videos_playlist_id ON public.videos USING btree (playlist_id);

CREATE INDEX ix_vouchers_child_id ON public.vouchers USING btree (child_id);

CREATE UNIQUE INDEX ix_vouchers_code ON public.vouchers USING btree (code);

CREATE INDEX ix_vouchers_partner_id ON public.vouchers USING btree (partner_id);

CREATE INDEX ix_wallet_transactions_child_id ON public.wallet_transactions USING btree (child_id);

CREATE INDEX ix_watch_progresses_child_id ON public.watch_progresses USING btree (child_id);

CREATE INDEX ix_watch_progresses_parent_id ON public.watch_progresses USING btree (parent_id);

CREATE INDEX ix_watch_progresses_video_id ON public.watch_progresses USING btree (video_id);

CREATE INDEX ix_xp_transactions_child_id ON public.xp_transactions USING btree (child_id);

CREATE UNIQUE INDEX ux_parents_email_active ON public.parents USING btree (lower(email)) WHERE (NOT is_deleted);

ALTER TABLE ONLY public.admins
    ADD CONSTRAINT fk_admins_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.book_authors
    ADD CONSTRAINT fk_book_authors_book_images_photo_image_id FOREIGN KEY (photo_image_id) REFERENCES public.book_images(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.book_authors
    ADD CONSTRAINT fk_book_authors_books_book_id FOREIGN KEY (book_id) REFERENCES public.books(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.book_store_links
    ADD CONSTRAINT fk_book_store_links_books_book_id FOREIGN KEY (book_id) REFERENCES public.books(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.books
    ADD CONSTRAINT fk_books_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.books
    ADD CONSTRAINT fk_books_book_images_author_photo_image_id FOREIGN KEY (author_photo_image_id) REFERENCES public.book_images(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.books
    ADD CONSTRAINT fk_books_book_images_back_cover_image_id FOREIGN KEY (back_cover_image_id) REFERENCES public.book_images(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.books
    ADD CONSTRAINT fk_books_book_images_cover_image_id FOREIGN KEY (cover_image_id) REFERENCES public.book_images(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.child_profile_change_requests
    ADD CONSTRAINT fk_child_profile_change_requests_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.children
    ADD CONSTRAINT fk_children_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.children
    ADD CONSTRAINT fk_children_families_family_id FOREIGN KEY (family_id) REFERENCES public.families(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.comment_likes
    ADD CONSTRAINT fk_comment_likes_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.comment_likes
    ADD CONSTRAINT fk_comment_likes_social_comments_comment_id FOREIGN KEY (comment_id) REFERENCES public.social_comments(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.donation_campaigns
    ADD CONSTRAINT fk_donation_campaigns_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.donation_campaigns
    ADD CONSTRAINT fk_donation_campaigns_partners_partner_id FOREIGN KEY (partner_id) REFERENCES public.partners(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.families
    ADD CONSTRAINT fk_families_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.focus_sessions
    ADD CONSTRAINT fk_focus_sessions_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.game_results
    ADD CONSTRAINT fk_game_results_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.game_results
    ADD CONSTRAINT fk_game_results_games_game_id FOREIGN KEY (game_id) REFERENCES public.games(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.games
    ADD CONSTRAINT fk_games_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.habit_categories
    ADD CONSTRAINT fk_habit_categories_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.habit_completions
    ADD CONSTRAINT fk_habit_completions_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.habit_completions
    ADD CONSTRAINT fk_habit_completions_habit_tasks_task_id FOREIGN KEY (task_id) REFERENCES public.habit_tasks(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.habit_task_assignments
    ADD CONSTRAINT fk_habit_task_assignments_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.habit_task_assignments
    ADD CONSTRAINT fk_habit_task_assignments_habit_tasks_task_id FOREIGN KEY (task_id) REFERENCES public.habit_tasks(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.habit_tasks
    ADD CONSTRAINT fk_habit_tasks_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.habit_tasks
    ADD CONSTRAINT fk_habit_tasks_habit_categories_category_id FOREIGN KEY (category_id) REFERENCES public.habit_categories(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.parents
    ADD CONSTRAINT fk_parents_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.parents
    ADD CONSTRAINT fk_parents_families_family_id FOREIGN KEY (family_id) REFERENCES public.families(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.password_reset_tokens
    ADD CONSTRAINT fk_password_reset_tokens_parents_parent_id FOREIGN KEY (parent_id) REFERENCES public.parents(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.playlists
    ADD CONSTRAINT fk_playlists_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.post_likes
    ADD CONSTRAINT fk_post_likes_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.post_likes
    ADD CONSTRAINT fk_post_likes_social_posts_post_id FOREIGN KEY (post_id) REFERENCES public.social_posts(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.reward_proposal_events
    ADD CONSTRAINT fk_reward_proposal_events_reward_proposals_proposal_id FOREIGN KEY (proposal_id) REFERENCES public.reward_proposals(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.reward_proposals
    ADD CONSTRAINT fk_reward_proposals_partners_partner_id FOREIGN KEY (partner_id) REFERENCES public.partners(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.reward_proposals
    ADD CONSTRAINT fk_reward_proposals_rewards_published_reward_id FOREIGN KEY (published_reward_id) REFERENCES public.rewards(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT fk_reward_redemptions_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT fk_reward_redemptions_parents_approved_by_parent_id FOREIGN KEY (approved_by_parent_id) REFERENCES public.parents(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.reward_redemptions
    ADD CONSTRAINT fk_reward_redemptions_rewards_reward_id FOREIGN KEY (reward_id) REFERENCES public.rewards(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.rewards
    ADD CONSTRAINT fk_rewards_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.rewards
    ADD CONSTRAINT fk_rewards_partners_partner_id FOREIGN KEY (partner_id) REFERENCES public.partners(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.screen_time_entries
    ADD CONSTRAINT fk_screen_time_entries_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.social_comments
    ADD CONSTRAINT fk_social_comments_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.social_comments
    ADD CONSTRAINT fk_social_comments_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.social_comments
    ADD CONSTRAINT fk_social_comments_social_comments_parent_comment_id FOREIGN KEY (parent_comment_id) REFERENCES public.social_comments(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.social_comments
    ADD CONSTRAINT fk_social_comments_social_posts_post_id FOREIGN KEY (post_id) REFERENCES public.social_posts(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.social_posts
    ADD CONSTRAINT fk_social_posts_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.social_posts
    ADD CONSTRAINT fk_social_posts_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.videos
    ADD CONSTRAINT fk_videos_admins_deleted_by FOREIGN KEY (deleted_by) REFERENCES public.admins(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.videos
    ADD CONSTRAINT fk_videos_playlists_playlist_id FOREIGN KEY (playlist_id) REFERENCES public.playlists(id);

ALTER TABLE ONLY public.vouchers
    ADD CONSTRAINT fk_vouchers_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.vouchers
    ADD CONSTRAINT fk_vouchers_partners_partner_id FOREIGN KEY (partner_id) REFERENCES public.partners(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.wallet_transactions
    ADD CONSTRAINT fk_wallet_transactions_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.watch_progresses
    ADD CONSTRAINT fk_watch_progresses_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.watch_progresses
    ADD CONSTRAINT fk_watch_progresses_parents_parent_id FOREIGN KEY (parent_id) REFERENCES public.parents(id) ON DELETE RESTRICT;

ALTER TABLE ONLY public.watch_progresses
    ADD CONSTRAINT fk_watch_progresses_videos_video_id FOREIGN KEY (video_id) REFERENCES public.videos(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.xp_transactions
    ADD CONSTRAINT fk_xp_transactions_children_child_id FOREIGN KEY (child_id) REFERENCES public.children(id) ON DELETE CASCADE;

