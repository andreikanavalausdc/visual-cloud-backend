import type { MigrationInterface, QueryRunner } from 'typeorm';

export class CreateWorkflows1796515200001 implements MigrationInterface {
  async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE SCHEMA app;

      CREATE TABLE app.operation_versions (
        id uuid PRIMARY KEY,
        code text NOT NULL CHECK (code ~ '^[a-z][a-z0-9_]*$'),
        title text NOT NULL,
        version integer NOT NULL CHECK (version > 0),
        input_kind text NOT NULL CHECK (input_kind IN ('CSV', 'JSON', 'IMAGE')),
        output_kind text NOT NULL CHECK (output_kind IN ('CSV', 'JSON', 'IMAGE')),
        parameter_contract jsonb NOT NULL CHECK (JSONB_TYPEOF(parameter_contract) = 'object'),
        description text NOT NULL,
        CONSTRAINT operation_versions_kind_code_version_key UNIQUE (input_kind, code, version)
      );

      CREATE TABLE app.workflows (
        id uuid PRIMARY KEY,
        owner_id uuid NOT NULL,
        name text NOT NULL CHECK (LENGTH(BTRIM(name)) BETWEEN 1 AND 120),
        archived_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
        CONSTRAINT workflows_archive_timestamp_check CHECK (archived_at IS NULL OR archived_at >= created_at)
      );
      CREATE INDEX workflows_owner_created_idx ON app.workflows (owner_id, created_at DESC, id DESC);

      CREATE TABLE app.workflow_versions (
        id uuid PRIMARY KEY,
        workflow_id uuid NOT NULL REFERENCES app.workflows(id),
        version integer NOT NULL CHECK (version > 0),
        created_at timestamptz NOT NULL DEFAULT CLOCK_TIMESTAMP(),
        published_at timestamptz,
        CONSTRAINT workflow_versions_workflow_version_key UNIQUE (workflow_id, version),
        CONSTRAINT workflow_versions_publication_timestamp_check CHECK (published_at IS NULL OR published_at >= created_at)
      );

      CREATE TABLE app.workflow_nodes (
        id uuid PRIMARY KEY,
        workflow_version_id uuid NOT NULL REFERENCES app.workflow_versions(id),
        ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 29),
        title text NOT NULL CHECK (LENGTH(BTRIM(title)) BETWEEN 1 AND 80),
        operation_version_id uuid NOT NULL REFERENCES app.operation_versions(id),
        parameters jsonb NOT NULL CHECK (JSONB_TYPEOF(parameters) = 'object'),
        position_x double precision NOT NULL,
        position_y double precision NOT NULL,
        CONSTRAINT workflow_nodes_version_id_key UNIQUE (workflow_version_id, id),
        CONSTRAINT workflow_nodes_version_ordinal_key UNIQUE (workflow_version_id, ordinal)
      );

      CREATE TABLE app.workflow_edges (
        workflow_version_id uuid NOT NULL REFERENCES app.workflow_versions(id),
        ordinal integer NOT NULL CHECK (ordinal BETWEEN 0 AND 28),
        source_node_id uuid NOT NULL,
        target_node_id uuid NOT NULL,
        PRIMARY KEY (workflow_version_id, source_node_id, target_node_id),
        CONSTRAINT workflow_edges_source_fk FOREIGN KEY (workflow_version_id, source_node_id)
          REFERENCES app.workflow_nodes(workflow_version_id, id),
        CONSTRAINT workflow_edges_target_fk FOREIGN KEY (workflow_version_id, target_node_id)
          REFERENCES app.workflow_nodes(workflow_version_id, id),
        CONSTRAINT workflow_edges_version_ordinal_key UNIQUE (workflow_version_id, ordinal),
        CONSTRAINT workflow_edges_one_output_key UNIQUE (workflow_version_id, source_node_id),
        CONSTRAINT workflow_edges_one_input_key UNIQUE (workflow_version_id, target_node_id),
        CONSTRAINT workflow_edges_no_self_link CHECK (source_node_id <> target_node_id)
      );

      CREATE TABLE app.workflow_saves (
        owner_id uuid NOT NULL,
        request_key uuid NOT NULL,
        request_fingerprint bytea NOT NULL CHECK (OCTET_LENGTH(request_fingerprint) = 32),
        workflow_version_id uuid NOT NULL UNIQUE REFERENCES app.workflow_versions(id),
        client_ids text[] NOT NULL CHECK (CARDINALITY(client_ids) BETWEEN 1 AND 30),
        PRIMARY KEY (owner_id, request_key)
      );

      CREATE FUNCTION app.guard_graph_edit() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
      DECLARE
        version_id uuid;
        publication timestamptz;
      BEGIN
        IF TG_OP = 'UPDATE' AND NEW.workflow_version_id <> OLD.workflow_version_id THEN
          RAISE EXCEPTION 'A graph record cannot move between versions' USING ERRCODE = '23514';
        END IF;
        version_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.workflow_version_id ELSE NEW.workflow_version_id END;
        SELECT published_at INTO publication FROM app.workflow_versions WHERE id = version_id FOR UPDATE;
        IF publication IS NOT NULL THEN
          RAISE EXCEPTION 'Published graph is immutable' USING ERRCODE = '23514';
        END IF;
        RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
      END;
      $$;

      CREATE TRIGGER workflow_nodes_edit BEFORE INSERT OR UPDATE OR DELETE ON app.workflow_nodes
        FOR EACH ROW EXECUTE FUNCTION app.guard_graph_edit();
      CREATE TRIGGER workflow_edges_edit BEFORE INSERT OR UPDATE OR DELETE ON app.workflow_edges
        FOR EACH ROW EXECUTE FUNCTION app.guard_graph_edit();

      CREATE FUNCTION app.guard_workflow_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
      DECLARE
        reached integer;
        node_count integer;
      BEGIN
        IF TG_OP = 'INSERT' THEN
          IF NEW.published_at IS NOT NULL THEN
            RAISE EXCEPTION 'A version must be created before publication' USING ERRCODE = '23514';
          END IF;
          RETURN NEW;
        END IF;
        IF OLD.published_at IS NOT NULL THEN
          RAISE EXCEPTION 'Published version is immutable' USING ERRCODE = '23514';
        END IF;
        IF TG_OP = 'DELETE' THEN
          RETURN OLD;
        END IF;
        IF ROW(NEW.id, NEW.workflow_id, NEW.version, NEW.created_at)
          IS DISTINCT FROM ROW(OLD.id, OLD.workflow_id, OLD.version, OLD.created_at) THEN
          RAISE EXCEPTION 'Version identity is immutable' USING ERRCODE = '23514';
        END IF;
        IF NEW.published_at IS NULL THEN
          RETURN NEW;
        END IF;

        SELECT COUNT(*) INTO node_count FROM app.workflow_nodes WHERE workflow_version_id = NEW.id;
        WITH RECURSIVE chain(id) AS (
          SELECT n.id FROM app.workflow_nodes n WHERE n.workflow_version_id = NEW.id AND NOT EXISTS (
            SELECT FROM app.workflow_edges e WHERE e.workflow_version_id = NEW.id AND e.target_node_id = n.id
          )
          UNION
          SELECT e.target_node_id FROM chain JOIN app.workflow_edges e
            ON e.workflow_version_id = NEW.id AND e.source_node_id = chain.id
        )
        SELECT COUNT(*) INTO reached FROM chain;

        IF node_count NOT BETWEEN 1 AND 30 OR reached <> node_count OR (
          SELECT COUNT(*) FROM app.workflow_edges WHERE workflow_version_id = NEW.id
        ) <> node_count - 1 THEN
          RAISE EXCEPTION 'A published graph must be one sequential chain' USING ERRCODE = '23514';
        END IF;
        IF EXISTS (
          SELECT FROM app.workflow_edges e
          JOIN app.workflow_nodes s ON s.id = e.source_node_id
          JOIN app.operation_versions source ON source.id = s.operation_version_id
          JOIN app.workflow_nodes t ON t.id = e.target_node_id
          JOIN app.operation_versions target ON target.id = t.operation_version_id
          WHERE e.workflow_version_id = NEW.id AND source.output_kind <> target.input_kind
        ) THEN
          RAISE EXCEPTION 'Incompatible operation types' USING ERRCODE = '23514';
        END IF;
        RETURN NEW;
      END;
      $$;

      CREATE TRIGGER workflow_versions_edit BEFORE INSERT OR UPDATE OR DELETE ON app.workflow_versions
        FOR EACH ROW EXECUTE FUNCTION app.guard_workflow_version();

      CREATE FUNCTION app.reject_immutable_edit() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
      BEGIN
        RAISE EXCEPTION 'Record is immutable' USING ERRCODE = '23514';
      END;
      $$;

      CREATE TRIGGER operation_versions_edit BEFORE UPDATE OR DELETE ON app.operation_versions
        FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_edit();
      CREATE TRIGGER workflow_saves_edit BEFORE UPDATE OR DELETE ON app.workflow_saves
        FOR EACH ROW EXECUTE FUNCTION app.reject_immutable_edit();

      INSERT INTO app.operation_versions (id, code, title, version, input_kind, output_kind, parameter_contract, description)
      VALUES
        ('c64330d0-3b07-5805-a2bf-f06577d72bb9', 'validate', 'Validate', 1, 'CSV', 'CSV',
          '{"type":"object","required":["required_columns"],"properties":{"required_columns":{"type":"array","minItems":1,"items":{"type":"string","minLength":1}}},"additionalProperties":false}',
          'Check required column names'),
        ('32834e72-3092-564d-bc1d-4631acbc58ee', 'filter', 'Filter', 1, 'CSV', 'CSV',
          '{"type":"object","required":["column","operator","value"],"properties":{"column":{"type":"string","minLength":1},"operator":{"enum":["GT","LT","EQ"]},"value":{"type":"number"}},"additionalProperties":false}',
          'Filter numeric values'),
        ('6b2b07aa-be37-5f4a-9c1e-4e6a4d026897', 'transform', 'Transform', 1, 'CSV', 'CSV',
          '{"type":"object","required":["source","target"],"properties":{"source":{"type":"string","minLength":1},"target":{"type":"string","minLength":1}},"additionalProperties":false,"x-distinctProperties":["source","target"]}',
          'Rename one column'),
        ('ebc65c5d-8e8d-5d0f-bd79-e183cf567318', 'export', 'Export', 1, 'CSV', 'CSV',
          '{"type":"object","required":["delimiter"],"properties":{"delimiter":{"enum":[",",";"]}},"additionalProperties":false}',
          'Export CSV with the selected delimiter');
    `);
  }

  async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      DROP TABLE app.workflow_saves, app.workflow_edges, app.workflow_nodes, app.workflow_versions,
        app.workflows, app.operation_versions;
      DROP FUNCTION app.guard_graph_edit(), app.guard_workflow_version(), app.reject_immutable_edit();
      DROP SCHEMA app;
    `);
  }
}
