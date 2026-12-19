import type { Metadata } from "next"
import { SITE } from "../../../_lib/site"

export const metadata: Metadata = {
  title: "Privacy Policy",
  description: `How Rhema by ${SITE.legalName} collects, uses, and protects your data.`,
}

const EFFECTIVE = "1 January 2025"
const CONTACT = "hello@openbezal.com"

export default function PrivacyPage() {
  return (
    <>
      <h1>Privacy Policy</h1>
      <p className="lead">Effective: {EFFECTIVE}</p>

      <p>
        Rhema is developed and operated by <strong>{SITE.legalName}</strong>{" "}
        (&ldquo;we&rdquo;, &ldquo;us&rdquo;, &ldquo;our&rdquo;). This policy
        explains what data we collect, why, and how we protect it.
      </p>

      <h2>1. Data we collect</h2>
      <h3>Desktop app (free tier)</h3>
      <p>
        The Rhema desktop application runs entirely on your device. We do{" "}
        <strong>not</strong> collect telemetry, usage analytics, or any personal
        data from the free desktop app. No account is required.
      </p>

      <h3>Trial sign-up</h3>
      <p>
        When you start a free trial we collect your <strong>email address</strong>{" "}
        and a <strong>device identifier</strong> to issue your activation code and
        prevent duplicate trials. We send a one-time verification code to your
        email.
      </p>

      <h3>Paid licence (Church &amp; Ministry plans)</h3>
      <p>When you purchase a licence we collect:</p>
      <ul>
        <li>Email address</li>
        <li>Church or organisation name (optional)</li>
        <li>Payment reference and transaction metadata via Paystack</li>
        <li>Device identifiers for the devices you activate</li>
      </ul>
      <p>
        We do <strong>not</strong> store card numbers or bank details. Payment
        processing is handled by{" "}
        <a href="https://paystack.com" target="_blank" rel="noopener noreferrer">
          Paystack
        </a>
        , subject to their own privacy policy.
      </p>

      <h3>Live transcription (paid feature)</h3>
      <p>
        When you use the live AI transcription feature, audio is streamed to{" "}
        <a href="https://deepgram.com" target="_blank" rel="noopener noreferrer">
          Deepgram
        </a>{" "}
        for real-time speech-to-text. We do not store audio recordings. Deepgram
        processes audio under their own data retention policy.
      </p>

      <h2>2. How we use your data</h2>
      <ul>
        <li>To issue and manage your licence and activation codes</li>
        <li>To send transactional emails (verification codes, activation codes)</li>
        <li>To track usage hours against your plan allowance</li>
        <li>To provide customer support when you contact us</li>
      </ul>
      <p>
        We do <strong>not</strong> sell your data, use it for advertising, or
        share it with third parties except as described above.
      </p>

      <h2>3. Data retention</h2>
      <p>
        We retain your account data for as long as your licence is active and for
        up to 2 years after expiry for accounting and support purposes. You may
        request deletion at any time by emailing us.
      </p>

      <h2>4. Your rights</h2>
      <p>
        You have the right to access, correct, or delete the personal data we hold
        about you. To exercise these rights, email{" "}
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
      </p>

      <h2>5. Cookies</h2>
      <p>
        This website uses minimal cookies. See our{" "}
        <a href="/legal/cookies">Cookie Policy</a> for details.
      </p>

      <h2>6. Changes to this policy</h2>
      <p>
        We may update this policy from time to time. Material changes will be
        announced via email to active licence holders. Continued use of Rhema
        after changes constitutes acceptance.
      </p>

      <h2>7. Contact</h2>
      <p>
        Questions about this policy? Email us at{" "}
        <a href={`mailto:${CONTACT}`}>{CONTACT}</a>.
      </p>
    </>
  )
}
