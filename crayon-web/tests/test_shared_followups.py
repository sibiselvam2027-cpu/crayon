"""Read-only shares display answers without assistant suggestion controls."""
import os
from unittest import TestCase, mock

import memory


class SharedFollowUps(TestCase):
    def test_saved_search_results_do_not_appear_as_user_prompts(self):
        prompt = {"role": "user", "text": "News from France?"}
        tool = {"role": "ai", "text": "```web-search\nFrance news\n```"}
        result = {"role": "user", "text": "[Search results for: France news]\n1. An article"}
        answer = {"role": "ai", "text": "Here is the answer."}
        self.assertEqual(memory._display_messages([prompt, tool, result, answer]), [prompt, answer])
        unmatched = [prompt, tool, {"role": "user", "text": "[Search results for: other]\nMy note"}]
        self.assertEqual(memory._display_messages(unmatched), unmatched)
        self.assertEqual(memory._display_messages([result]), [result])

    def test_terminal_blocks_only(self):
        for block in (
            "<follow-ups>\nWhat happened?\nWhat next?\n</follow-ups>",
            "  <FOLLOW-UPS >What next?</Follow-Ups >  \r\n",
            "```follow-ups\nWhat next?\n```",
            "  ``` Follow-Ups \r\nWhat next?\r\n  ```  \r\n",
        ):
            with self.subTest(block=block):
                text = "Answer.\r\n" + block
                self.assertEqual(memory._shared_text({"role": "ai", "text": text}), "Answer.")
                self.assertEqual(memory._shared_text({"role": "user", "text": text}), text)

    def test_prose_and_code_examples_survive(self):
        example = "```xml\n<follow-ups>Example</follow-ups>\n```\nKeep this answer."
        for suffix in ("", "\n<follow-ups>Actual controls</follow-ups>"):
            self.assertEqual(memory._shared_text({"role": "ai", "text": example + suffix}), example)

    @mock.patch.dict(os.environ, {"SECRET_KEY": "test-shared-page-only"})
    def test_shared_page_keeps_escaping_both_roles(self):
        saved = memory._enc_json([
            {"role": "user", "text": "<follow-ups>Keep me</follow-ups>"},
            {"role": "ai", "text": "A & B <example>\n<follow-ups>Omit me</follow-ups>"},
        ])
        with mock.patch.object(memory, "db", return_value=[(saved,)]):
            page = memory.shared_page("s1234567890").body.decode()
        self.assertIn("&lt;follow-ups&gt;Keep me&lt;/follow-ups&gt;", page)
        self.assertIn("A &amp; B &lt;example&gt;", page)
        self.assertNotIn("Omit me", page)
