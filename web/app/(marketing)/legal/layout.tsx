import type { ReactNode } from "react"
import { SiteNav } from "../../_components/sections/site-nav"
import { SiteFooter } from "../../_components/sections/site-footer"
import { Container } from "../../_components/ui/container"

export default function LegalLayout({ children }: { children: ReactNode }) {
  return (
    <>
      <SiteNav stars={0} />
      <main>
        <Container className="py-20 lg:py-[100px]">
          <div className="prose prose-invert max-w-3xl">
            {children}
          </div>
        </Container>
      </main>
      <SiteFooter />
    </>
  )
}
