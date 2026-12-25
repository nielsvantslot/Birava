"use client";

import { Suspense } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { avatarSrc, cn } from "@/lib/utils";
import { NAV_ITEMS } from "@/components/layout/nav-items";
import { useSignOut } from "@/components/layout/use-sign-out";
import { UsernameLabel } from "@/components/ui/username-label";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";

interface SidebarNavProps {
  userId?: string;
  username?: string;
  avatarUrl?: string | null;
  isDeveloper?: boolean;
  unreadCount?: number;
}

export function SidebarNav({ userId, username, avatarUrl, isDeveloper, unreadCount = 0 }: SidebarNavProps) {
  return (
    <Suspense fallback={<SidebarInner pathname="" userId={userId} username={username} avatarUrl={avatarUrl} isDeveloper={isDeveloper} unreadCount={unreadCount} />}>
      <SidebarInnerWithPathname userId={userId} username={username} avatarUrl={avatarUrl} isDeveloper={isDeveloper} unreadCount={unreadCount} />
    </Suspense>
  );
}

function SidebarInnerWithPathname(props: SidebarNavProps) {
  const pathname = usePathname();
  return <SidebarInner pathname={pathname} {...props} />;
}

function SidebarInner({
  pathname,
  userId,
  username,
  avatarUrl,
  isDeveloper,
  unreadCount = 0,
}: SidebarNavProps & { pathname: string }) {
  const { signOut } = useSignOut();

  return (
    <aside className="sidebar hidden md:flex md:w-[76px] xl:w-60 fixed left-0 top-0 h-screen z-40">
      <Link href="/dashboard" className="sidebar-brand" aria-label="Birava home" prefetch={false}>
        <svg viewBox="0 0 24 24">
          <path d="M7 3h9l-1 4h1.5a1 1 0 011 1.2l-1.8 9A2 2 0 0114 19h-5a2 2 0 01-1.97-1.8L5 8.2A1 1 0 016 7h1z"></path>
          <path d="M15.5 10.5H19a1 1 0 011 1v1a2 2 0 01-2 2h-1.2"></path>
          <path d="M9 3v4"></path>
        </svg>
        <span>Birava</span>
      </Link>

      <nav className="sidebar-nav">
        {/* prefetch={false}: this sidebar renders on every authenticated
            page, so its links sit in the viewport on every navigation —
            staleTimes.dynamic is 0 (next.config.ts), so prefetching them is
            pure waste. */}
        <Link
          href="/notifications"
          // The visible label is hidden while the sidebar is collapsed to icons.
          aria-label={unreadCount > 0 ? `Notifications, ${unreadCount} unread` : "Notifications"}
          className={cn(
            pathname === "/notifications" || pathname.startsWith("/notifications/") ? "active" : undefined
          )}
          prefetch={false}
        >
          <svg viewBox="0 0 24 24">
            <path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9"></path>
            <path d="M13.7 21a2 2 0 01-3.4 0"></path>
          </svg>
          {unreadCount > 0 && (
            <span className="badge">{unreadCount > 9 ? "9+" : unreadCount}</span>
          )}
          <span className="label">Notifications</span>
        </Link>
        {NAV_ITEMS.map(({ href, label, icon }) => {
          const active = pathname === href || pathname.startsWith(href + "/");
          const isProfile = href === "/profile";
          return (
            // Prefetching a dynamic route's RSC payload here is pure waste —
            // staleTimes.dynamic is 0 (next.config.ts), so every navigation
            // refetches regardless of what's already prefetched.
            <Link key={href} href={href} aria-label={label} className={cn(active && "active")} prefetch={false}>
              {isProfile && avatarUrl && userId ? (
                <span className="sidebar-avatar">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={avatarSrc(userId, avatarUrl)} alt="" />
                </span>
              ) : (
                icon
              )}
              <span className="label">{label}</span>
            </Link>
          );
        })}
      </nav>

      <div className="sidebar-more">
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button aria-label="More">
              <svg viewBox="0 0 24 24">
                <path d="M4 7h16M4 12h16M4 17h16"></path>
              </svg>
              <span className="label">More</span>
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" side="top" className="w-48">
            <UsernameLabel
              as="div"
              className="px-3 py-2"
              block
              name={<p className="text-sm font-semibold">{username ?? "User"}</p>}
              isDeveloper={isDeveloper}
            />
            <DropdownMenuSeparator />
            <DropdownMenuItem asChild>
              <Link href="/profile" className="cursor-pointer" prefetch={false}>
                Profile
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href="/people" className="cursor-pointer" prefetch={false}>
                Find people
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem asChild>
              <Link href="/achievements" className="cursor-pointer" prefetch={false}>
                Achievements
              </Link>
            </DropdownMenuItem>
            <DropdownMenuItem
              onClick={signOut}
              className="cursor-pointer text-[var(--destructive)]"
            >
              Sign out
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </aside>
  );
}
