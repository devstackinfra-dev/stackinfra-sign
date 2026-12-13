ALTER TABLE "tenant_invitations"
  ADD CONSTRAINT "tenant_invitations_status_check"
  CHECK (status IN ('pending', 'accepted', 'revoked', 'expired'));
