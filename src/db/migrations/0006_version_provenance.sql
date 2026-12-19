ALTER TABLE project_versions ADD COLUMN prompts jsonb,
  ADD COLUMN model varchar(120);
