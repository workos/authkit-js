# Changelog

## [0.20.6](https://github.com/workos/authkit-js/compare/v0.20.5...v0.20.6) (2026-12-02)


### Bug Fixes

* add fetch timeout to prevent indefinite hangs ([#118](https://github.com/workos/authkit-js/issues/118)) ([8ce55c3](https://github.com/workos/authkit-js/commit/8ce55c3dbe0ae9d6d4041641d224fc7829715801))

## [0.20.5](https://github.com/workos/authkit-js/compare/v0.20.4...v0.20.5) (2026-10-09)


### Bug Fixes

* decode JWT claims as UTF-8 ([#145](https://github.com/workos/authkit-js/issues/145)) ([b797256](https://github.com/workos/authkit-js/commit/b797256c136ace9ae2ddda71c7c408049ac16b60))

## [0.20.4](https://github.com/workos/authkit-js/compare/v0.20.3...v0.20.4) (2026-09-29)


### Bug Fixes

* stop session refresh after sign-out ([#141](https://github.com/workos/authkit-js/issues/141)) ([040a8e7](https://github.com/workos/authkit-js/commit/040a8e7e259f1b2393abc2f9421ee340a4f73d0d))

## [0.20.3](https://github.com/workos/authkit-js/compare/v0.20.2...v0.20.3) (2026-09-17)


### Bug Fixes

* Support multiple `workos-has-session` cookies ([#137](https://github.com/workos/authkit-js/issues/137)) ([9d7530d](https://github.com/workos/authkit-js/commit/9d7530da0b69a785ea6fdee3fca0d0634e3070dc))

## [0.20.2](https://github.com/workos/authkit-js/compare/v0.20.1...v0.20.2) (2026-07-23)


### Bug Fixes

* bump ws from 8.18.0 to 8.21.0 ([#128](https://github.com/workos/authkit-js/issues/128)) ([6d35a01](https://github.com/workos/authkit-js/commit/6d35a01cd2ff87ac4560d39c17c273adec61fb5e))
* Preserve session on transient refresh failures ([#130](https://github.com/workos/authkit-js/issues/130)) ([e3d5188](https://github.com/workos/authkit-js/commit/e3d5188218060223d42661dd7d5f7df3cdfa85a5))

## [0.20.1](https://github.com/workos/authkit-js/compare/v0.20.0...v0.20.1) (2026-06-11)


### Bug Fixes

* catch lock timeout errors instead of leaking to app ([#117](https://github.com/workos/authkit-js/issues/117)) ([e31a902](https://github.com/workos/authkit-js/commit/e31a90204a212cbc6731ae25a18e020c5aee06d3))
* harden state and signOut returnTo against untrusted redirects ([#122](https://github.com/workos/authkit-js/issues/122)) ([138b602](https://github.com/workos/authkit-js/commit/138b60287e2497b7860b56bda781b3746f6db755))

## [0.20.0](https://github.com/workos/authkit-js/compare/v0.19.0...v0.20.0) (2026-03-24)


### Features

* support multi-app cookies and scoped storage keys ([#114](https://github.com/workos/authkit-js/issues/114)) ([c85b7ca](https://github.com/workos/authkit-js/commit/c85b7cad0534800a556307a1dc3e30f638ba6f87))
