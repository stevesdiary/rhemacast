import { Button } from "../ui/button"
import { Container } from "../ui/container"
import { Reveal } from "../ui/reveal"
import { SectionHeading } from "./section-heading"
import { SITE } from "../../_lib/site"

const TIERS = [
  {
    name: "Free",
    price: null,
    description:
      "The full desktop app — verse detection, NDI broadcast, song management, and remote control. Free forever, no account needed.",
    features: [
      "Real-time verse detection",
      "NDI broadcast output",
      "Song & schedule management",
      "Remote control (mobile)",
      "Offline Bible search",
      "Windows & macOS",
    ],
    cta: { label: "Download free", href: SITE.repo.releases },
    highlight: false,
  },
  {
    name: "Church",
    price: "₦10,000",
    period: "/month",
    description:
      "Adds live AI speech-to-text so Rhema transcribes the sermon in real time — no manual typing, no delay.",
    features: [
      "Everything in Free",
      "Live AI transcription (8 hrs/month)",
      "1 device",
      "Verse detection from live audio",
      "14-day free trial",
    ],
    cta: { label: "Start free trial", href: `${SITE.url}/trial` },
    highlight: true,
  },
  {
    name: "Ministry",
    price: "₦25,000",
    period: "/month",
    description:
      "For ministries running multiple screens or campuses. More hours, more devices, priority support.",
    features: [
      "Everything in Church",
      "Live AI transcription (20 hrs/month)",
      "Up to 3 devices",
      "Lexicon & Strong's integration",
      "Priority support",
      "14-day free trial",
    ],
    cta: { label: "Start free trial", href: `${SITE.url}/trial` },
    highlight: false,
  },
]

export function PricingSection() {
  return (
    <section
      id="pricing"
      aria-labelledby="pricing-heading"
      className="py-20 lg:py-[120px]"
    >
      <Container className="flex flex-col gap-10">
        <Reveal>
          <SectionHeading id="pricing-heading">Pricing</SectionHeading>
        </Reveal>

        <Reveal>
          <p className="max-w-2xl text-lg leading-8 text-muted-foreground">
            The core app is free and open-source. Paid plans unlock live AI
            transcription — the engine that lets Rhema hear the sermon and find
            verses automatically.
          </p>
        </Reveal>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
          {TIERS.map((tier) => (
            <Reveal key={tier.name}>
              <div
                className={`flex h-full flex-col gap-6 border p-8 ${
                  tier.highlight
                    ? "border-accent bg-accent/5"
                    : "border-border-strong"
                }`}
              >
                <div className="flex flex-col gap-2">
                  {tier.highlight && (
                    <span className="w-fit rounded-full bg-accent/15 px-3 py-0.5 text-xs font-medium text-accent">
                      Most popular
                    </span>
                  )}
                  <p className="text-xl font-medium text-foreground">
                    {tier.name}
                  </p>
                  <div className="flex items-baseline gap-1">
                    {tier.price ? (
                      <>
                        <span className="text-[34px] font-medium leading-none tracking-[-0.04em] text-foreground">
                          {tier.price}
                        </span>
                        <span className="text-sm text-muted-foreground">
                          {tier.period}
                        </span>
                      </>
                    ) : (
                      <span className="text-[34px] font-medium leading-none tracking-[-0.04em] text-foreground">
                        Free
                      </span>
                    )}
                  </div>
                  <p className="text-sm leading-6 text-muted-foreground">
                    {tier.description}
                  </p>
                </div>

                <ul className="flex flex-col gap-2">
                  {tier.features.map((f) => (
                    <li
                      key={f}
                      className="flex items-start gap-2 text-sm text-muted-foreground"
                    >
                      <span className="mt-0.5 text-accent" aria-hidden>
                        ✓
                      </span>
                      {f}
                    </li>
                  ))}
                </ul>

                <div className="mt-auto">
                  <Button
                    href={tier.cta.href}
                    variant={tier.highlight ? "primary" : "ghost"}
                    className="w-full justify-center"
                  >
                    {tier.cta.label}
                  </Button>
                </div>
              </div>
            </Reveal>
          ))}
        </div>

        <Reveal>
          <p className="text-sm text-muted-foreground">
            Need more hours?{" "}
            <a
              href={`${SITE.url}/portal`}
              className="text-foreground underline underline-offset-4 hover:text-accent"
            >
              Top up with an hour pack
            </a>{" "}
            (10 hrs for ₦12,000, valid 90 days). All prices in Nigerian Naira.
          </p>
        </Reveal>
      </Container>
    </section>
  )
}
