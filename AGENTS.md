# Hobbiton Guide

Hobbiton raises six Laravel starter kits (Vue, React, Svelte, Livewire, API, Blade) from shared smials under `smials/`. Read `README.md` for the full picture. These rules matter most when you change code here.

## Where a change belongs

- `raised/` is disposable. Edit inside `smials/`, or edit a raised kit and run `composer tend -- --<kit> --once` so the change is copied back.
- Put a change in the lowest smial that every affected kit shares. A change to an Action belongs in `auth`, a controller change for every Inertia kit belongs in `inertia`, and a component change belongs in the frontend smial.
- When you change a frontend component, make the same change in `inertia-vue`, `inertia-react` and `inertia-svelte`. File names, props and copy stay identical across the three. `livewire` mirrors the same screens with Flux.
- `hobbiton.json` defines each kit's smials, excluded files and placeholders. Update it when you add a smial or a kit.

## Team kits

- A team kit (a kit with a `base` in `hobbiton.json`, such as `api-teams`) is its base kit's smials plus team smials. It takes its base kit's repository, `node` and replacements, and its own `exclude` adds to the base kit's, which is how a team kit drops a base file. Team code goes in the lowest team smial that every affected team kit shares.
- Tend a team kit only for team code. Tending a base file from a team kit writes an override into a team smial, which belongs in `team-overrides.json`. A fix for the base kits is made by tending the base kit.
- Tend overrides a base file in `teams-<base>`, or in `teams` when every team kit raises that base smial. Otherwise it refuses, and you create `smials/teams-<base>` and add it to the team kits that raise `<base>`.
- `smials/teams` sends invitations through `App\Actions\CreateTeamInvitationUrl`, which it does not define. Every team kit's own smial must provide it. `teams-api` provides the API version, which links to `FRONTEND_URL`, and `teams-web` provides the web version, which links to the login page with `?invitation=`.
- The team routes in `teams-api` require a verified email (`EnsureEmailIsVerified`). That is deliberate, so keep new team routes inside that group.
- The Inertia team kits (`vue-teams`, `react-teams`, `svelte-teams`) add `teams`, `teams-web`, `teams-inertia` and `teams-inertia-<frontend>`. Their `app`, `routes` and `tests/Feature` must stay identical across the three.
- Personal teams cannot be shared. `TeamPolicy` denies `inviteMember` and `addMember` for them and `ValidTeamInvitation` rejects invitations to them. Create a team to collaborate.
- `TeamPolicy` is the only place that decides what a user may do with a team. The permission flags sent to the team screens (`TeamPermissionsData`, the `can_*` flags on `TeamData` and `TeamMemberData`, and their Livewire `TeamController` counterparts) ask it with `$user->can()`, and the screens read those flags instead of comparing roles. Pass a team from `$user->teamWithMembership()` or `$user->teams`, and members from `$team->members`, so the policy reads the loaded membership instead of querying for every check.
- Make a team frontend change in `teams-inertia-vue`, `teams-inertia-react` and `teams-inertia-svelte` together, with identical file names, props, copy and `data-test` attributes.
- The Livewire team kit (`livewire-teams`) adds `teams`, `teams-web` and `teams-livewire`. Its team screens mirror the Inertia ones with Flux, using the same copy and `data-test` attributes. Change a team screen in all four frontends together. Livewire forms that share a page scope their errors with the hidden `form` marker, so keep it when you add a form.
- `GET dashboard` (named `dashboard`) only redirects to the current team's dashboard. The page is `team.dashboard` at `{current_team:slug}/dashboard`.
- Run `composer overrides` after you change a base file that a team smial overrides, and `composer overrides -- --accept` once the team copy is up to date.
- Survey a team kit with its base kit. Team kits are delivered as an overlay of their base kit (`php artisan pack`), never on their own.

## Verifying

- `composer test` runs Hobbiton's own tests, including the check that the Inertia kits share identical PHP.
- `composer survey -- --<kit>` runs a kit's `composer test` without the Browser suite (Pint, Rector, oxlint, PHPStan, TypeScript, type coverage and 100% code coverage). Add `--tend` to copy lock files and formatter fixes back.
- Survey every kit a shared smial feeds before you finish.
- `composer harvest` updates every kit's dependencies. Composer's cooldown policy (`policy.cooldown`) holds back releases younger than two days, so keep it in every `composer.json`.
