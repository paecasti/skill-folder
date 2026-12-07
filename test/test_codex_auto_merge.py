import contextlib
import io
import itertools
import json
import os
from pathlib import Path
import re
import subprocess
import textwrap
import time
import unittest
from unittest.mock import patch


WORKFLOW = Path(__file__).resolve().parents[1] / ".github/workflows/codex-auto-merge.yml"
SCRIPT = compile(textwrap.dedent(re.search(
    r"python3 - <<'PY'\n(.*?)^ {10}PY$", WORKFLOW.read_text(encoding="utf-8"), re.S | re.M
)[1]), str(WORKFLOW), "exec")
REPO = "paecasti/skill-folder"
HEAD = "a" * 40
STALE = "b" * 40
HEAD_BRANCH = "codex/reviewed-change"
HEAD_REF = f"refs/heads/{HEAD_BRANCH}"
PR_ARGS = ("27", "--repo", REPO)
AUTO_MERGE = ("pr", "merge", *PR_ARGS, "--auto", "--squash", "--match-head-commit", HEAD)
DISABLE = ("pr", "merge", *PR_ARGS, "--disable-auto")
RULESET_NODE_ID = "RRS_test_42"


def summary(sha=HEAD, *, findings=False):
    code_review = dict(commit_sha=sha, status="completed", has_any_findings=findings,
                       has_unresolved_findings=findings)
    state = dict(code_review=code_review, security_review=dict.fromkeys(code_review))
    return dict(id=1, updated_at="2026-12-07T17:00:00Z",
                user=dict(login="chatgpt-codex-connector[bot]", id=199175422),
                body="<!-- codex-pull-request-review-summary -->\n"
                     f"<!-- codex-review-state:v1 {json.dumps(state)} -->")


class CodexAutoMergeTest(unittest.TestCase):
    def setUp(self):
        self.pr = dict(baseRefName="main", headRefName=HEAD_BRANCH, headRefOid=HEAD, state="OPEN",
                       isDraft=False, isCrossRepository=False, autoMergeRequest=None)
        self.pr_changes = {}
        self.review = summary()
        self.comment_changes = {}
        self.calls = []
        self.statuses = []
        self.merged_or_queued = None
        self.fail_status = None
        self.fail_merge = False
        self.fail_ruleset = False
        self.fail_graphql = False
        self.rule = dict(type="required_status_checks", ruleset_id=42, parameters={
            "required_status_checks": [{"context": "codex-approval", "integration_id": 15368}],
            "strict_required_status_checks_policy": False,
        })
        self.rules = [self.rule]
        self.ruleset = dict(id=42, target="branch", enforcement="active",
                            bypass_actors=[], rules=[self.rule], node_id=RULESET_NODE_ID)
        self.graphql_node = dict(id=RULESET_NODE_ID, databaseId=42, enforcement="ACTIVE",
                                 bypassActors={"totalCount": 0})
        self.graphql_response = {"data": {"node": self.graphql_node}}
        self.source_ref = dict(name=HEAD_BRANCH, prefix="refs/heads/", target={"oid": HEAD},
                               refUpdateRule=None, rules={"totalCount": 0}, asHead={"totalCount": 0})
        self.cleanup_pr = dict(merged=False, baseRefName="main", headRefName=HEAD_BRANCH,
                               headRefOid=HEAD, isCrossRepository=False)
        self.cleanup = dict(nameWithOwner=REPO, deleteBranchOnMerge=True,
                            defaultBranchRef={"name": "main"}, pullRequest=self.cleanup_pr,
                            source=None, asBase={"totalCount": 0})
        self.cleanup_response = {"data": {"repository": self.cleanup}}
        self.fail_delete = False
        self.source_after_failed_delete = self.source_ref
        self.env = dict(REPO=REPO, PR="27", EVENT_SHA=HEAD, EVENT_ACTION="opened",
                        TRUSTED_APPROVAL_PRODUCER="true")
        self.views = itertools.count(1)
        self.comment_reads = itertools.count(1)

    def mock_command(self, command, *, timeout, check=False, env=None):
        self.assertEqual(timeout, 60)
        if command[0] == "git":
            self.calls.append(tuple(command))
            self.assertTrue(check)
            if command[1] == "init":
                self.assertEqual(command[2:4], ["--bare", "--quiet"])
            else:
                self.assertEqual(command[3:], [
                    "-c", "credential.helper=", "-c", "credential.https://github.com.helper=!gh auth git-credential",
                    "push", f"--force-with-lease={HEAD_REF}:{HEAD}", f"https://github.com/{REPO}.git", f":{HEAD_REF}",
                ])
                self.assertEqual(env["GIT_TERMINAL_PROMPT"], "0")
                if self.fail_delete:
                    self.cleanup["source"] = self.source_after_failed_delete
                    raise subprocess.CalledProcessError(1, command)
                self.cleanup["source"] = None
            return subprocess.CompletedProcess(command, 0)
        self.assertEqual(command[0], "gh")
        args = tuple(command[1:])
        self.calls.append(args)
        if args[:2] == ("pr", "view"):
            self.assertEqual(args[2:5], PR_ARGS)
            view = next(self.views)
            self.pr.update(self.pr_changes.get(view, {}))
            return json.dumps(self.pr)
        if args == DISABLE:
            self.assertTrue(check)
            self.pr["autoMergeRequest"] = None
            return subprocess.CompletedProcess(command, 0)
        if args == AUTO_MERGE:
            self.assertTrue(check)
            if self.fail_merge:
                raise subprocess.CalledProcessError(1, command)
            self.merged_or_queued = "queued" if self.pr.get("mergeStateStatus") == "BLOCKED" else "merged"
            self.cleanup_pr["merged"] = self.merged_or_queued == "merged"
            return subprocess.CompletedProcess(command, 0)
        if args[:3] == ("api", "--method", "POST"):
            self.assertEqual(args[3], f"repos/{REPO}/statuses/{HEAD}")
            self.assertEqual(args[4:6], ("-f", "context=codex-approval"))
            state = args[7].removeprefix("state=")
            if state == self.fail_status:
                raise subprocess.CalledProcessError(1, command)
            self.statuses.append(state)
            return "{}"
        if args == ("api", "--paginate", "--slurp", f"repos/{REPO}/issues/27/comments?per_page=100"):
            review = self.comment_changes.get(next(self.comment_reads), self.review)
            return json.dumps([[review]])
        if args == ("api", "--paginate", "--slurp", f"repos/{REPO}/rules/branches/main?per_page=100"):
            return json.dumps([self.rules])
        if args == ("api", f"repos/{REPO}/rulesets/42?includes_parents=true"):
            if self.fail_ruleset:
                raise subprocess.CalledProcessError(1, command)
            return json.dumps(self.ruleset)
        if args[:2] == ("api", "graphql"):
            if "associatedPullRequests" in args[3]:
                self.assertEqual(args[4:], ("-f", "owner=paecasti", "-f", "name=skill-folder",
                                           "-F", "number=27", "-f", f"branch={HEAD_BRANCH}",
                                           "-f", f"ref={HEAD_REF}"))
                return json.dumps(self.cleanup_response)
            self.assertIn("bypassActors(first: 1) { totalCount }", args[3])
            self.assertEqual(args[4:], ("-f", f"id={RULESET_NODE_ID}"))
            if self.fail_graphql:
                raise subprocess.CalledProcessError(1, command)
            return json.dumps(self.graphql_response)
        self.fail(f"Unexpected gh command: {args}")

    def run_workflow(self):
        with (patch.dict(os.environ, self.env, clear=True),
              patch.object(subprocess, "check_output", side_effect=self.mock_command),
              patch.object(subprocess, "run", side_effect=self.mock_command),
              patch.object(time, "sleep"), contextlib.redirect_stdout(io.StringIO()) as output):
            exec(SCRIPT, {})
        return output.getvalue()

    def git_calls(self):
        return [args for args in self.calls if args[0] == "git"]

    def assert_no_activation(self):
        self.assertNotIn(AUTO_MERGE, self.calls)
        self.assertIsNone(self.merged_or_queued)
        self.assertEqual(self.git_calls(), [])

    def test_publishes_success_before_request_with_validated_sha(self):
        self.run_workflow()
        self.assertEqual(self.statuses, ["pending", "success"])
        publish = next(i for i, args in enumerate(self.calls) if "state=success" in args)
        rule_read = self.calls.index(("api", f"repos/{REPO}/rulesets/42?includes_parents=true"))
        merge = self.calls.index(AUTO_MERGE)
        self.assertLess(publish, rule_read)
        self.assertLess(rule_read, merge)
        self.assertEqual(self.calls[merge + 1][:2], ("api", "graphql"))

    def test_blocked_pr_can_wait_for_other_required_checks(self):
        self.pr["mergeStateStatus"] = "BLOCKED"
        self.cleanup["source"] = self.source_ref
        self.run_workflow()
        self.assertEqual(self.merged_or_queued, "queued")
        self.assertEqual(self.statuses, ["pending", "success"])
        self.assertEqual(self.git_calls(), [])

    def test_comment_event_uses_the_current_head(self):
        self.env.update(EVENT_SHA="", EVENT_ACTION="edited")
        self.run_workflow()
        self.assertIn(AUTO_MERGE, self.calls)

    def test_synchronize_cancels_stale_auto_merge_before_reenabling(self):
        self.env["EVENT_ACTION"] = "synchronize"
        self.pr["autoMergeRequest"] = {"enabledAt": "previous"}
        self.run_workflow()
        self.assertLess(self.calls.index(DISABLE), self.calls.index(AUTO_MERGE))

    def test_converted_to_draft_cancels_stale_auto_merge_and_stays_pending(self):
        self.env["EVENT_ACTION"] = "converted_to_draft"
        self.pr.update(isDraft=True, autoMergeRequest={"enabledAt": "previous"})
        self.run_workflow()
        self.assertIn(DISABLE, self.calls)
        self.assertEqual(self.statuses, ["pending"])
        self.assert_no_activation()

    def test_draft_stays_pending(self):
        self.pr["isDraft"] = True
        self.run_workflow()
        self.assertEqual(self.statuses, ["pending"])
        self.assert_no_activation()

    def test_out_of_scope_or_stale_event_does_not_write(self):
        for change in (dict(baseRefName="other"), dict(isCrossRepository=True),
                       dict(state="CLOSED"), dict(headRefOid=STALE)):
            with self.subTest(change=change):
                self.setUp()
                self.pr.update(change)
                self.run_workflow()
                self.assertEqual(self.statuses, [])
                self.assertEqual(len(self.calls), 1)

    def test_no_success_for_old_head_findings_or_untrusted_review(self):
        for review in (summary(STALE), summary(findings=True),
                       dict(summary(), user=dict(login="chatgpt-codex-connector[bot]", id=42))):
            with self.subTest(review=review):
                self.setUp()
                self.review = review
                with self.assertRaisesRegex(RuntimeError, "No verified Codex approval"):
                    self.run_workflow()
                self.assertEqual(self.statuses, ["pending", "failure"])
                self.assert_no_activation()

    def test_invalid_review_state_blocks_activation(self):
        self.review["body"] = self.review["body"].replace('"completed"', "invalid json")
        with self.assertRaises(json.JSONDecodeError):
            self.run_workflow()
        self.assertEqual(self.statuses, ["pending", "failure"])
        self.assert_no_activation()

    def test_review_changed_during_validation_must_be_read_again(self):
        self.comment_changes[2] = dict(self.review, updated_at="2026-12-07T17:01:00Z")
        self.run_workflow()
        comments = [args for args in self.calls if "/comments?" in args[-1]]
        self.assertEqual(len(comments), 6)
        self.assertIn(AUTO_MERGE, self.calls)

    def test_head_change_before_success_blocks_activation(self):
        self.pr_changes[3] = dict(headRefOid=STALE)
        with self.assertRaisesRegex(RuntimeError, "HEAD or eligibility changed"):
            self.run_workflow()
        self.assertEqual(self.statuses, ["pending", "failure"])
        self.assert_no_activation()

    def test_pr_changes_after_publication_keep_the_review_status(self):
        for change in (dict(headRefOid=STALE), dict(isDraft=True), dict(baseRefName="other")):
            with self.subTest(change=change):
                self.setUp()
                self.pr_changes[5] = change
                with self.assertRaisesRegex(RuntimeError, "HEAD or eligibility changed"):
                    self.run_workflow()
                self.assertEqual(self.statuses, ["pending", "success"])
                self.assert_no_activation()

    def test_review_change_after_publication_blocks_activation(self):
        self.comment_changes[3] = summary(findings=True)
        with self.assertRaisesRegex(RuntimeError, "approval changed"):
            self.run_workflow()
        self.assertEqual(self.statuses, ["pending", "success", "pending"])
        self.assert_no_activation()

    def test_unverified_producer_keeps_the_review_status(self):
        del self.env["TRUSTED_APPROVAL_PRODUCER"]
        self.run_workflow()
        self.assertEqual(self.statuses, ["pending", "success"])
        self.assert_no_activation()

    def test_ruleset_must_be_active_app_pinned_and_without_bypasses(self):
        for case in ("absent", "wrong source", "any source", "hidden bypasses", "bypass",
                     "inactive", "missing detail rule", "merge queue", "request failed"):
            with self.subTest(case=case):
                self.setUp()
                check = self.rule["parameters"]["required_status_checks"][0]
                if case == "absent":
                    self.rules = []
                elif case == "wrong source":
                    check["integration_id"] = 199175422
                elif case == "any source":
                    del check["integration_id"]
                elif case == "hidden bypasses":
                    del self.ruleset["bypass_actors"]
                    del self.ruleset["node_id"]
                elif case == "bypass":
                    self.ruleset["bypass_actors"] = [{"actor_type": "RepositoryRole", "bypass_mode": "always"}]
                elif case == "inactive":
                    self.ruleset["enforcement"] = "evaluate"
                elif case == "missing detail rule":
                    self.ruleset["rules"] = []
                elif case == "merge queue":
                    self.rules.append(dict(type="merge_queue"))
                elif case == "request failed":
                    self.fail_ruleset = True
                with self.assertRaises((RuntimeError, subprocess.CalledProcessError)):
                    self.run_workflow()
                self.assertEqual(self.statuses, ["pending", "success"])
                self.assert_no_activation()

    def test_hidden_rest_list_uses_explicit_zero_from_graphql(self):
        del self.ruleset["bypass_actors"]
        self.run_workflow()
        self.assertTrue(any(args[:2] == ("api", "graphql") for args in self.calls))
        self.assertEqual(self.statuses, ["pending", "success"])
        self.assertIn(AUTO_MERGE, self.calls)

    def test_graphql_requires_a_confirmed_active_ruleset_and_zero_bypasses(self):
        overrides = (
            {"id": "another_node"}, {"databaseId": 43}, {"enforcement": "DISABLED"},
            {"bypassActors": None}, {"bypassActors": {}}, {"bypassActors": {"totalCount": None}},
            {"bypassActors": {"totalCount": False}}, {"bypassActors": {"totalCount": 1}},
        )
        for override in overrides:
            with self.subTest(override=override):
                self.setUp()
                del self.ruleset["bypass_actors"]
                self.graphql_node.update(override)
                with self.assertRaisesRegex(RuntimeError, "with no bypass"):
                    self.run_workflow()
                self.assertEqual(self.statuses, ["pending", "success"])
                self.assert_no_activation()

    def test_missing_or_failed_graphql_response_preserves_review_status(self):
        for case in ("missing node", "partial error", "request failed"):
            with self.subTest(case=case):
                self.setUp()
                del self.ruleset["bypass_actors"]
                if case == "missing node":
                    self.graphql_response["data"]["node"] = None
                elif case == "partial error":
                    self.graphql_response["errors"] = [{"type": "FORBIDDEN"}]
                else:
                    self.fail_graphql = True
                with self.assertRaises((RuntimeError, subprocess.CalledProcessError)):
                    self.run_workflow()
                self.assertEqual(self.statuses, ["pending", "success"])
                self.assert_no_activation()

    def test_visible_rest_list_takes_precedence_over_graphql(self):
        for reported_value in (None, [{"actor_type": "RepositoryRole", "bypass_mode": "pull_request"}]):
            with self.subTest(reported_value=reported_value):
                self.setUp()
                self.ruleset["bypass_actors"] = reported_value
                with self.assertRaisesRegex(RuntimeError, "with no bypass"):
                    self.run_workflow()
                self.assertFalse(any(args[:2] == ("api", "graphql") for args in self.calls))
                self.assertEqual(self.statuses, ["pending", "success"])
                self.assert_no_activation()

    def test_failed_status_publication_blocks_activation_and_surfaces_error(self):
        for failure in ("pending", "success"):
            with self.subTest(failure=failure):
                self.setUp()
                self.fail_status = failure
                with self.assertRaises(subprocess.CalledProcessError):
                    self.run_workflow()
                self.assertEqual(self.statuses, [] if failure == "pending" else ["pending"])
                self.assert_no_activation()

    def test_failed_merge_request_surfaces_error_without_revoking_review(self):
        self.fail_merge = True
        with self.assertRaises(subprocess.CalledProcessError) as caught:
            self.run_workflow()
        self.assertEqual(tuple(caught.exception.cmd[1:]), AUTO_MERGE)
        self.assertEqual(self.statuses, ["pending", "success"])
        self.assertIsNone(self.merged_or_queued)
        self.assertEqual(self.git_calls(), [])

    def test_matching_unprotected_branch_is_deleted_after_merge_confirmation(self):
        self.cleanup["source"] = self.source_ref
        self.run_workflow()
        init, push = self.git_calls()
        self.assertLess(self.calls.index(AUTO_MERGE), self.calls.index(init))
        self.assertEqual(init[-1], push[2])
        self.assertIn(f"--force-with-lease={HEAD_REF}:{HEAD}", push)
        self.assertEqual(self.statuses, ["pending", "success"])

    def test_cleanup_skips_ineligible_branches_after_merge(self):
        cases = (
            ("cleanup", {"deleteBranchOnMerge": False}),
            ("cleanup", {"defaultBranchRef": {"name": HEAD_BRANCH}}),
            ("cleanup", {"source": None}),
            ("cleanup", {"asBase": {"totalCount": 1}}),
            ("cleanup_pr", {"isCrossRepository": True}),
            ("cleanup_pr", {"baseRefName": "other"}),
            ("cleanup_pr", {"headRefName": "codex/other"}),
            ("cleanup_pr", {"headRefOid": STALE}),
            ("source_ref", {"target": {"oid": STALE}}),
            ("source_ref", {"name": "codex/other"}),
            ("source_ref", {"prefix": "refs/tags/"}),
            ("source_ref", {"refUpdateRule": {"allowsDeletions": False}}),
            ("source_ref", {"rules": {"totalCount": 1}}),
            ("source_ref", {"asHead": {"totalCount": 1}}),
            ("source_ref", {"asHead": {"totalCount": False}}),
        )
        for target, override in cases:
            with self.subTest(target=target, override=override):
                self.setUp()
                self.cleanup["source"] = self.source_ref
                getattr(self, target).update(override)
                self.run_workflow()
                self.assertEqual(self.git_calls(), [])
                self.assertEqual(self.statuses, ["pending", "success"])

    def test_cleanup_does_not_retry_deletion_if_git_refuses_it(self):
        self.cleanup["source"] = self.source_ref
        self.fail_delete = True
        self.source_after_failed_delete = {**self.source_ref, "target": {"oid": STALE}}
        with self.assertRaises(subprocess.CalledProcessError):
            self.run_workflow()
        self.assertEqual(len(self.git_calls()), 2)
        self.assertEqual(self.cleanup["source"]["target"]["oid"], STALE)
        self.assertEqual(self.statuses, ["pending", "success"])

    def test_cleanup_accepts_native_deletion_racing_with_the_git_push(self):
        self.cleanup["source"] = self.source_ref
        self.fail_delete = True
        self.source_after_failed_delete = None
        self.assertIn("Source branch already deleted", self.run_workflow())
        self.assertEqual(len(self.git_calls()), 2)
        self.assertEqual(self.statuses, ["pending", "success"])

    def test_partial_cleanup_response_is_reported_without_changing_approval(self):
        self.cleanup["source"] = self.source_ref
        self.cleanup_response["errors"] = [{"type": "FORBIDDEN"}]
        with self.assertRaisesRegex(RuntimeError, "branch cleanup eligibility"):
            self.run_workflow()
        self.assertEqual(self.git_calls(), [])
        self.assertEqual(self.statuses, ["pending", "success"])


if __name__ == "__main__":
    unittest.main()
