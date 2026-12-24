import Login from "./page"

export { metadata } from "./page"

type Props = {
  params: Promise<{ countryCode: string }>
}

/**
 * A signed-out shopper who opens a deeper account address (Orders, Profile, Addresses, Email preferences) sees the
 * sign-in form on that address instead of "Page not found". The slot has no page for those addresses, so without
 * this default Next answers 404. Signing in re-renders the layout on the same address, which then shows the page asked for.
 */
export default function LoginDefault({ params }: Props) {
  return <Login params={params} searchParams={Promise.resolve({})} />
}
