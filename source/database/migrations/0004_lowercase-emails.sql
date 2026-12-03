-- NOT VALID: the rows already there aren't checked, so the deploy can't fail
-- on an address kept before every write lowercased it, and none is
-- rewritten. Every write from here on is checked, and a row taken off the
-- list is written again only as it's listed again, with the list's address
ALTER TABLE "users" ADD CONSTRAINT "users_email_check" CHECK ("users"."email" = lower("users"."email")) NOT VALID;
