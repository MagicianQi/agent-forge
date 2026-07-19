UPDATE agent
SET runtime_config = CASE provider
  WHEN 'codex' THEN '{"permissionMode":"yolo"}'
  ELSE '{"permissionMode":"bypassPermissions"}'
END
WHERE runtime_config = '{}';
