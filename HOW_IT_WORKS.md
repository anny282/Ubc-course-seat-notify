What we built: UBC Course Seat Notifier (Chrome extension)
The goal
Get notified automatically when a specific UBC Workday course section has
an unreserved seat open up, without having to manually refresh Workday.

Background: how we found this was possible
Find Course Sections in Workday returns overall enrolled/capacity numbers
in the search results, but that number alone isn't reliable. A section can
show something like 189/190 while the one remaining seat is reserved for a
specific group, not available to a general student.

When you click into a specific section's detail view, Workday's app makes
a separate request that returns much more detailed data, including a field
called:
wd:Unreserved_Seats_Available
with a value like "1 of 160". That's the number that actually matters -
seats any student can enroll in.

We confirmed this request can be called directly and repeatedly (e.g. via
fetch with credentials: 'include') without needing to redo the search
first, and that it works using the browser's existing Workday login
session - no special auth token required beyond normal cookies.

We also confirmed the reverse: the search results list does NOT contain
this section-specific ID anywhere in its HTML or its own network response.
The ID only becomes available once you actually click into a section and
that detail request fires.

The design
Rather than trying to script Workday's UI (clicking through term pickers,
search boxes, etc. - which we tried first and found fragile, since it
breaks whenever Workday's page structure shifts slightly), the extension
works like this:

1. Watch, don't click
A small script runs in the page's own JavaScript context and patches
window.fetch and XMLHttpRequest so it can inspect every response Workday's
app receives. It's watching for one specific fingerprint: any response
containing a field with propertyName "wd:Unreserved_Seats_Available". That
can only mean one thing - a section detail just loaded.

2. Follow, don't scrape
When that's detected, a small floating box appears on the page asking
"Track seat availability?" with the course label pre-filled (guessed from
the page's visible text) and a Follow button. Clicking it saves the
request URL and label to a persistent list stored by the extension -
nothing about the current browser session, just a stable identifier for
that course section.

3. Poll independently
In the background, on a timer (Chrome's alarms API), the extension
fetches every followed section's URL directly - no tab opens, no
re-searching, no re-clicking anything. It's the same request Workday's
own app makes, just triggered on a schedule instead of by a click.

4. Notify
The fetched JSON is checked for wd:Unreserved_Seats_Available. If the
value's first number (the "X of Y") is above 0, that's an open seat -
triggers a desktop notification and an email (via EmailJS, since a browser
extension can't send email on its own). It won't repeat the notification
for the same opening - it only re-arms once the section fills back up and
opens again later.

5. Handle logouts gracefully
Requests depend on an active Workday login session (UBC uses CWL + Duo
2FA, so there's no way to script around that, by design). If a request
comes back as an HTML login page instead of JSON, the extension detects
that, sends a one-time reminder to log back in, and pauses itself rather
than silently failing on every check. The followed-sections list is
untouched by this - since it only stores stable URLs, not session data,
nothing needs to be re-done after logging back in except re-enabling the
extension.

What this avoids
No UI automation (clicking dropdowns, typing into search boxes, waiting
for page renders) - which is what made the first version of this fragile
and slow.
No manual URL-copying or DevTools work for each new course - following a
section is just a click on a button that appears naturally while browsing.
No dependency on Workday's visual layout staying the same - only depends
on the JSON field name staying the same, which is a much more stable
target.
