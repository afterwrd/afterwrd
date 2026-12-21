-- What a friend's check of this site found is kept as codes ("upload"), not as the words shown for them (3h2-7): the
-- rule that an upload's finding stays till it's put away matched the words, so rewording them would have turned it
-- off. Each kept finding (at most a dozen rows a site) has its words turned back into their codes, in order. Every
-- one matches: none of the words has changed since they were first kept (12 Nov 2026). A row left with no code
-- (words this release doesn't have) would be a finding it can't say, so it goes.
UPDATE checked SET problems = (
  SELECT json_group_array(code) FROM (
    SELECT CASE j.value
        WHEN 'The Cloudflare account it was given has no Worker for your site.'
          THEN 'missing'
        WHEN 'More than one Cloudflare account it was given has a Worker for your site.'
          THEN 'several'
        WHEN 'Cloudflare wouldn''t hand over your site''s code.'
          THEN 'unreadable'
        WHEN 'Your site''s code isn''t the published afterwrd release it says it is.'
          THEN 'code'
        WHEN 'The code serving your site''s visitors isn''t the signed afterwrd release.'
          THEN 'serving'
        WHEN 'Your site says it''s a release that isn''t signed with afterwrd''s own key.'
          THEN 'unsigned'
        WHEN 'The Cloudflare account it was given isn''t the one at your site''s address.'
          THEN 'account'
        WHEN 'Since the last check, something other than a signed afterwrd release was uploaded or made live as your site''s code.'
          THEN 'upload'
        WHEN 'There were too many uploads to your site''s code since the last check to look at them all.'
          THEN 'too-many'
        WHEN 'Twice running, Cloudflare didn''t hand over another Worker in your Cloudflare account, so it couldn''t make sure that Worker isn''t connected to your site''s database.'
          THEN 'unread'
        WHEN 'Cloudflare hands out some of your site''s files without its code checking them first.'
          THEN 'files'
        WHEN 'Your site isn''t set up the way afterwrd sets it up (what it''s connected to, or where its requests and logs go).'
          THEN 'setup'
      END AS code
    FROM json_each(checked.problems) j ORDER BY j.key
  ) WHERE code IS NOT NULL
) WHERE problems IS NOT NULL;
DELETE FROM checked WHERE problems = '[]';
