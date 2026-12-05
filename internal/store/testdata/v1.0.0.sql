-- The database as v1.0.0 left it: its real schema (taken from a v1.0.0 server
-- started on an empty database, before it had any schema_migrations table),
-- plus a little data. TestUpgradeFromV100 upgrades this with the current code.

CREATE TABLE public.log_settings (
    user_id text NOT NULL,
    enabled boolean DEFAULT true NOT NULL,
    retention_days integer DEFAULT 90 NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE TABLE public.message_logs (
    id bigint NOT NULL,
    user_id text NOT NULL,
    network_id text NOT NULL,
    network_name text DEFAULT ''::text NOT NULL,
    channel text DEFAULT ''::text NOT NULL,
    nick text DEFAULT ''::text NOT NULL,
    type text NOT NULL,
    text text DEFAULT ''::text NOT NULL,
    "timestamp" timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.message_logs_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.message_logs_id_seq OWNED BY public.message_logs.id;

CREATE TABLE public.networks (
    id text NOT NULL,
    user_id text NOT NULL,
    name text NOT NULL,
    host text NOT NULL,
    port integer DEFAULT 6667 NOT NULL,
    tls boolean DEFAULT false NOT NULL,
    password text DEFAULT ''::text NOT NULL,
    nick text NOT NULL,
    alt_nick text DEFAULT ''::text NOT NULL,
    username text DEFAULT ''::text NOT NULL,
    realname text DEFAULT ''::text NOT NULL,
    auto_join text[] DEFAULT '{}'::text[] NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    sasl_mechanism text DEFAULT ''::text NOT NULL,
    sasl_username text DEFAULT ''::text NOT NULL,
    sasl_password text DEFAULT ''::text NOT NULL,
    on_connect text[] DEFAULT '{}'::text[] NOT NULL,
    joined_chans text[] DEFAULT '{}'::text[] NOT NULL
);

CREATE TABLE public.user_uploads (
    id bigint NOT NULL,
    user_id text NOT NULL,
    filename text NOT NULL,
    upload_type text NOT NULL,
    uploaded_at timestamp with time zone DEFAULT now() NOT NULL
);

CREATE SEQUENCE public.user_uploads_id_seq
    START WITH 1
    INCREMENT BY 1
    NO MINVALUE
    NO MAXVALUE
    CACHE 1;

ALTER SEQUENCE public.user_uploads_id_seq OWNED BY public.user_uploads.id;

CREATE TABLE public.users (
    id text NOT NULL,
    username text NOT NULL,
    password_hash text NOT NULL,
    display_name text DEFAULT ''::text NOT NULL,
    role text DEFAULT 'user'::text NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    avatar_url text DEFAULT ''::text NOT NULL,
    theme text DEFAULT 'dark'::text NOT NULL,
    sidebar_collapsed text DEFAULT '{}'::text NOT NULL,
    sidebar_network_order text DEFAULT '[]'::text NOT NULL
);

ALTER TABLE ONLY public.message_logs ALTER COLUMN id SET DEFAULT nextval('public.message_logs_id_seq'::regclass);

ALTER TABLE ONLY public.user_uploads ALTER COLUMN id SET DEFAULT nextval('public.user_uploads_id_seq'::regclass);

ALTER TABLE ONLY public.log_settings
    ADD CONSTRAINT log_settings_pkey PRIMARY KEY (user_id);

ALTER TABLE ONLY public.message_logs
    ADD CONSTRAINT message_logs_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.networks
    ADD CONSTRAINT networks_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.user_uploads
    ADD CONSTRAINT user_uploads_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_pkey PRIMARY KEY (id);

ALTER TABLE ONLY public.users
    ADD CONSTRAINT users_username_key UNIQUE (username);

CREATE INDEX message_logs_chan_ts ON public.message_logs USING btree (user_id, network_id, lower(channel), "timestamp" DESC);

CREATE INDEX message_logs_user_chan ON public.message_logs USING btree (user_id, channel);

CREATE INDEX message_logs_user_net ON public.message_logs USING btree (user_id, network_id);

CREATE INDEX message_logs_user_ts ON public.message_logs USING btree (user_id, "timestamp" DESC);

CREATE INDEX networks_user_id ON public.networks USING btree (user_id);

CREATE INDEX user_uploads_user_id ON public.user_uploads USING btree (user_id);

ALTER TABLE ONLY public.log_settings
    ADD CONSTRAINT log_settings_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.message_logs
    ADD CONSTRAINT message_logs_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.networks
    ADD CONSTRAINT networks_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;

ALTER TABLE ONLY public.user_uploads
    ADD CONSTRAINT user_uploads_user_id_fkey FOREIGN KEY (user_id) REFERENCES public.users(id) ON DELETE CASCADE;


INSERT INTO users (id, username, password_hash, display_name, role) VALUES
  ('u-admin', 'admin', '$2a$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234', 'Admin', 'admin'),
  ('u-alice', 'alice', '$2a$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ01234', 'Alice A', 'user');
INSERT INTO networks (id, user_id, name, host, port, tls, nick, auto_join, joined_chans) VALUES
  ('n-libera', 'u-alice', 'Libera', 'irc.libera.chat', 6697, true, 'alice', '{#go-nuts,#korechat}', '{#go-nuts}');
INSERT INTO log_settings (user_id, enabled, retention_days) VALUES ('u-alice', true, 30);
INSERT INTO message_logs (user_id, network_id, network_name, channel, nick, type, text, "timestamp") VALUES
  ('u-alice', 'n-libera', 'Libera', '#go-nuts', 'bob', 'PRIVMSG', 'hello from the old days', '2026-01-02 03:04:05+00'),
  ('u-alice', 'n-libera', 'Libera', '#go-nuts', 'alice', 'PRIVMSG', 'second line', '2026-01-02 03:05:00+00'),
  ('u-alice', 'n-libera', 'Libera', '', 'bob', 'PRIVMSG', 'a private message', '2026-01-02 03:06:00+00'),
  ('u-alice', 'n-libera', 'Libera', '#go-nuts', 'carol', 'JOIN', '', '2026-01-02 03:07:00+00');
INSERT INTO user_uploads (user_id, filename, upload_type) VALUES ('u-alice', 'pic.png', 'attachment');
