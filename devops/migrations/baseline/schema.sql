--
-- PostgreSQL database dump
--

\restrict foRhGzK3PSxAGbJhws8z4VZQni6TU0LkJwr1dZZ3iS5Cn2v7vKFBz3T8CgfMw7Y

-- Dumped from database version 18.7
-- Dumped by pg_dump version 18.7

SET statement_timeout = 0;
SET lock_timeout = 0;
SET idle_in_transaction_session_timeout = 0;
SET transaction_timeout = 0;
SET client_encoding = 'UTF8';
SET standard_conforming_strings = on;
SELECT pg_catalog.set_config('search_path', '', false);
SET check_function_bodies = false;
SET xmloption = content;
SET client_min_messages = warning;
SET row_security = off;

--
-- Name: SCHEMA public; Type: COMMENT; Schema: -; Owner: -
--

COMMENT ON SCHEMA public IS 'standard public schema';


--
-- Name: controle_error_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.controle_error_enum AS ENUM (
    'E2.003',
    'E2.004',
    'E2.005',
    'E2.006',
    'E2.007',
    'E2.008',
    'E2.009',
    'E2.010',
    'E2.011',
    'E2.012',
    'E2.013',
    'E2.014',
    'E2.015',
    'E2.016',
    'E2.017',
    'E2.018',
    'E2.019',
    'E2.020',
    'E2.021',
    'E2.022',
    'E2.023',
    'E2.024',
    'E2.025',
    'E2.026',
    'E2.033',
    'E2.034',
    'E2.035',
    'E2.036',
    'E2.041',
    'E2.042',
    'E2.046',
    'E2.047',
    'E2.051',
    'E2.052',
    'E2.054',
    'E2.055',
    'E2.056',
    'E2.057',
    'E2.058',
    'E2.059',
    'E2.060',
    'E2.061',
    'E2.201',
    'E2.202',
    'E2.203',
    'E2.204',
    'E2.205',
    'E2.207',
    'E2.208',
    'E2.209',
    'E2.210',
    'E2.999'
);


--
-- Name: controle_evenement_type_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.controle_evenement_type_enum AS ENUM (
    'ERREUR',
    'AVERTISSEMENT',
    'INFORMATION'
);


--
-- Name: controle_name_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.controle_name_enum AS ENUM (
    'CTL002',
    'CTL003',
    'CTL004',
    'CTL005',
    'CTL006',
    'CTL007',
    'CTL008',
    'CTL009',
    'CTL010',
    'CTL011',
    'CTL012',
    'CTL013',
    'CTL014',
    'CTL015',
    'CTL016',
    'CTL017',
    'CTL018',
    'CTL019',
    'CTL020',
    'CTL021',
    'CTL022',
    'CTL023',
    'CTL024',
    'CTL025',
    'CTL026',
    'CTL034',
    'CTL035',
    'CTL036',
    'CTL041',
    'CTL042',
    'CTL046',
    'CTL047',
    'CTL051',
    'CTL052',
    'CTL054',
    'CTL055',
    'CTL056',
    'CTL057',
    'CTL058',
    'CTL059',
    'CTL060',
    'CTL061',
    'CTL201',
    'CTL202',
    'CTL203',
    'CTL204',
    'CTL205',
    'CTL207',
    'CTL208',
    'CTL209',
    'CTL210',
    'CTL_TECHNICAL_ERROR'
);


--
-- Name: controle_type_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.controle_type_enum AS ENUM (
    'CONTROLE_V1',
    'CONTROLE_V2'
);


--
-- Name: depot_controle_sandre_status_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.depot_controle_sandre_status_enum AS ENUM (
    'PENDING',
    'SUCCESS',
    'FAILED'
);


--
-- Name: depot_controle_status_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.depot_controle_status_enum AS ENUM (
    'PENDING',
    'SUCCESS',
    'FAILED'
);


--
-- Name: depot_error_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.depot_error_enum AS ENUM (
    'UPLOAD_FAILED',
    'ENQUEUE_FAILED',
    'DROITS_INSUFFISANTS',
    'FLUX_QUALIFIE_INTERDIT',
    'SANDRE_UPLOAD_FAILED',
    'SANDRE_POLL_TIMEOUT',
    'SANDRE_POLL_FAILED',
    'CONTROLE_METIER_TECHNICAL_FAILURE'
);


--
-- Name: depot_etape_metier_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.depot_etape_metier_enum AS ENUM (
    'CONTROLE_REFERENTIEL',
    'CONTROLE_METIER',
    'SCENARIO_SANDRE',
    'FINALISATION_IMPORT'
);


--
-- Name: depot_status_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.depot_status_enum AS ENUM (
    'EN_COURS_DE_TRAITEMENT',
    'INTEGRE',
    'INTEGRE_PARTIELLEMENT',
    'REJETE'
);


--
-- Name: depot_step_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.depot_step_enum AS ENUM (
    'PENDING',
    'UPLOADING_TO_S3',
    'CONTROLE_IN_PROGRESS',
    'CONTROLE_COMPLETED',
    'CONTROLE_FAILED',
    'CONTROLE_SANDRE_IN_PROGRESS',
    'CONTROLE_SANDRE_COMPLETED',
    'CONTROLE_SANDRE_FAILED',
    'PARSER_SANDRE_IN_PROGRESS',
    'PARSER_SANDRE_FAILED',
    'READY_FOR_SFTP',
    'SFTP_IN_PROGRESS',
    'SFTP_FAILED',
    'SFTP_COMPLETED',
    'MASA_CALLED_ENPOINT',
    'SEND_TO_AGENCE_DE_L_EAU',
    'SEND_EMAIL_TO_DEPOSANT'
);


--
-- Name: depot_step_history_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.depot_step_history_enum AS ENUM (
    'PENDING',
    'UPLOADING_TO_S3',
    'CONTROLE_IN_PROGRESS',
    'CONTROLE_COMPLETED',
    'CONTROLE_FAILED',
    'CONTROLE_SANDRE_IN_PROGRESS',
    'CONTROLE_SANDRE_COMPLETED',
    'CONTROLE_SANDRE_FAILED',
    'PARSER_SANDRE_IN_PROGRESS',
    'PARSER_SANDRE_FAILED',
    'READY_FOR_SFTP',
    'SFTP_IN_PROGRESS',
    'SFTP_FAILED',
    'SFTP_COMPLETED',
    'MASA_CALLED_ENPOINT',
    'SEND_TO_AGENCE_DE_L_EAU',
    'SEND_EMAIL_TO_DEPOSANT'
);


--
-- Name: masa_statut_enum; Type: TYPE; Schema: public; Owner: -
--

CREATE TYPE public.masa_statut_enum AS ENUM (
    'REFUSE',
    'INTEGRE',
    'INTEGRATION_PARTIELLE'
);


SET default_tablespace = '';

SET default_table_access_method = heap;

--
-- Name: controle; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.controle (
    id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    name public.controle_name_enum NOT NULL,
    type public.controle_type_enum,
    success boolean,
    evenement_type public.controle_evenement_type_enum,
    error public.controle_error_enum,
    error_params character varying[],
    depot_id character varying
);


--
-- Name: depot; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.depot (
    id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    nom_original_fichier character varying NOT NULL,
    path character varying,
    upload_expires_at timestamp with time zone,
    rapport_path character varying,
    taille_fichier bigint NOT NULL,
    type character varying NOT NULL,
    error public.depot_error_enum,
    step public.depot_step_enum,
    step_history public.depot_step_history_enum[] DEFAULT '{}'::public.depot_step_history_enum[],
    etape_metier public.depot_etape_metier_enum,
    status public.depot_status_enum DEFAULT 'EN_COURS_DE_TRAITEMENT'::public.depot_status_enum NOT NULL,
    controle_status public.depot_controle_status_enum,
    controle_sandre_status public.depot_controle_sandre_status_enum,
    itv_cdn bigint,
    user_id character varying
);


--
-- Name: masa; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.masa (
    id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    depot_id character varying NOT NULL,
    numero_depot_verseau_1 character varying,
    statut public.masa_statut_enum NOT NULL,
    statut_masa character varying,
    rapport text
);


--
-- Name: reponse_sandre; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public.reponse_sandre (
    id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    jeton character varying NOT NULL,
    acceptation_status integer NOT NULL,
    is_conformant boolean NOT NULL,
    code_scenario character varying NOT NULL,
    version_scenario character varying NOT NULL,
    errors jsonb,
    raw jsonb,
    depot_id character varying
);


--
-- Name: user; Type: TABLE; Schema: public; Owner: -
--

CREATE TABLE public."user" (
    id character varying NOT NULL,
    created_at timestamp with time zone DEFAULT now() NOT NULL,
    updated_at timestamp with time zone DEFAULT now() NOT NULL,
    sub character varying NOT NULL,
    email character varying,
    nom character varying,
    prenom character varying
);


--
-- Name: masa PK_06d6c9adf8e9c50c97892ae191a; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.masa
    ADD CONSTRAINT "PK_06d6c9adf8e9c50c97892ae191a" PRIMARY KEY (id);


--
-- Name: reponse_sandre PK_7621c16d0fe5e512d72a8d4ca72; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reponse_sandre
    ADD CONSTRAINT "PK_7621c16d0fe5e512d72a8d4ca72" PRIMARY KEY (id);


--
-- Name: depot PK_90d6d40026ca8276389f30a0455; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.depot
    ADD CONSTRAINT "PK_90d6d40026ca8276389f30a0455" PRIMARY KEY (id);


--
-- Name: controle PK_aa154e891e1fcc529d252470f99; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.controle
    ADD CONSTRAINT "PK_aa154e891e1fcc529d252470f99" PRIMARY KEY (id);


--
-- Name: user PK_cace4a159ff9f2512dd42373760; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT "PK_cace4a159ff9f2512dd42373760" PRIMARY KEY (id);


--
-- Name: reponse_sandre REL_275cbb6281d8a0963f27676a5a; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reponse_sandre
    ADD CONSTRAINT "REL_275cbb6281d8a0963f27676a5a" UNIQUE (depot_id);


--
-- Name: user UQ_3641ff83ff7c23b2760b3df56d4; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public."user"
    ADD CONSTRAINT "UQ_3641ff83ff7c23b2760b3df56d4" UNIQUE (sub);


--
-- Name: masa UQ_e7cd21b4e56709353cb6da42869; Type: CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.masa
    ADD CONSTRAINT "UQ_e7cd21b4e56709353cb6da42869" UNIQUE (depot_id);


--
-- Name: IDX_3546d5bf9ea86d315759dc4b38; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_3546d5bf9ea86d315759dc4b38" ON public.depot USING btree (user_id);


--
-- Name: IDX_3641ff83ff7c23b2760b3df56d; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_3641ff83ff7c23b2760b3df56d" ON public."user" USING btree (sub);


--
-- Name: IDX_7fdd51211d58ba89a8638bd4cc; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_7fdd51211d58ba89a8638bd4cc" ON public.controle USING btree (depot_id);


--
-- Name: IDX_c472160dce2eeb4eb52e3a79f1; Type: INDEX; Schema: public; Owner: -
--

CREATE INDEX "IDX_c472160dce2eeb4eb52e3a79f1" ON public.depot USING btree (itv_cdn);


--
-- Name: reponse_sandre FK_275cbb6281d8a0963f27676a5ad; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.reponse_sandre
    ADD CONSTRAINT "FK_275cbb6281d8a0963f27676a5ad" FOREIGN KEY (depot_id) REFERENCES public.depot(id);


--
-- Name: depot FK_3546d5bf9ea86d315759dc4b382; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.depot
    ADD CONSTRAINT "FK_3546d5bf9ea86d315759dc4b382" FOREIGN KEY (user_id) REFERENCES public."user"(id);


--
-- Name: controle FK_7fdd51211d58ba89a8638bd4cc2; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.controle
    ADD CONSTRAINT "FK_7fdd51211d58ba89a8638bd4cc2" FOREIGN KEY (depot_id) REFERENCES public.depot(id);


--
-- Name: masa FK_e7cd21b4e56709353cb6da42869; Type: FK CONSTRAINT; Schema: public; Owner: -
--

ALTER TABLE ONLY public.masa
    ADD CONSTRAINT "FK_e7cd21b4e56709353cb6da42869" FOREIGN KEY (depot_id) REFERENCES public.depot(id);


--
-- PostgreSQL database dump complete
--

\unrestrict foRhGzK3PSxAGbJhws8z4VZQni6TU0LkJwr1dZZ3iS5Cn2v7vKFBz3T8CgfMw7Y

