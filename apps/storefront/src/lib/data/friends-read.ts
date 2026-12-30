import { cache } from "react"
import { readFriends } from "./friends"

// One answer per page render: the menu link, the dashboard card and the page all use it.
export const friendsRead = cache(readFriends)
