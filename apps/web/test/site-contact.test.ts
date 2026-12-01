import { expect, test } from "bun:test";
import { contactFrom, fillContact } from "../scripts/site-contact.ts";

const page = '<p>Write to <a href="mailto:CRITIQS_CONTACT_EMAIL">CRITIQS_CONTACT_EMAIL</a> at CRITIQS_CONTACT_ADDRESS.</p>';

test("the host's settings fill every placeholder, escaped", () => {
  const contact = contactFrom({ CRITIQS_CONTACT_EMAIL: " owner@example.com ", CRITIQS_CONTACT_ADDRESS: "1 Main St & Co, Springfield" });
  expect(fillContact(page, contact)).toBe('<p>Write to <a href="mailto:owner@example.com">owner@example.com</a> at 1 Main St &amp; Co, Springfield.</p>');
});

test("a missing or malformed setting shows a note, never the placeholder or markup", () => {
  const contact = contactFrom({ CRITIQS_CONTACT_EMAIL: "not an email", CRITIQS_CONTACT_ADDRESS: "<script>" });
  expect(contact).toEqual({ email: null, address: null });
  const filled = fillContact(page, contact);
  expect(filled).not.toContain("CRITIQS_CONTACT");
  expect(filled).toContain("(set on the live site)");
});

test("a value with dollar signs is written as given", () => {
  const filled = fillContact(page, contactFrom({ CRITIQS_CONTACT_EMAIL: "a$$b@example.com", CRITIQS_CONTACT_ADDRESS: "Box $& 5, $' Lane" }));
  expect(filled).toContain("mailto:a$$b@example.com");
  expect(filled).toContain("Box $&amp; 5, $' Lane");
  expect(filled).not.toContain("CRITIQS_CONTACT");
});
