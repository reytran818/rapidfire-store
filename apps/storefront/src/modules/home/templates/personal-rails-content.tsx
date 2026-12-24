"use client"

import { GuestForYou, HomeRails } from "@modules/personal/home-rails"
import RecentlyViewedSection from "@modules/personal/recently-viewed-section"

export default function PersonalRailsContent() {
  return (
    <>
      <HomeRails />
      <GuestForYou />
      <RecentlyViewedSection />
    </>
  )
}
