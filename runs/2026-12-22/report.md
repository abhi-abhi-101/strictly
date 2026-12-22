# Morning report: night of 2026-12-22

10 fixes merged on their own, 22 waiting for you, 5 we could not do safely and 3 items stopped early.

10 changes merged during the night, while 22 remain in progress and await human review. Work on 3 items stopped due to network errors during survey or gate steps. A total of 85 items were set aside for future nights.

## What got done
- [#18](https://github.com/abhi-abhi-101/swagger/pull/18) lib/decorators/api-response.decorator.ts: JavaScript identical, types identical, guard clean
- [#19](https://github.com/abhi-abhi-101/swagger/pull/19) lib/explorers/api-operation.explorer.ts: JavaScript identical, types identical, guard clean
- [#20](https://github.com/abhi-abhi-101/swagger/pull/20) lib/utils/built-in-type-schema.util.ts: JavaScript identical, types identical, guard clean
- [#26](https://github.com/abhi-abhi-101/swagger/pull/26) lib/type-helpers/deep-partial-type.helper.ts: JavaScript identical, types identical, guard clean
- [#27](https://github.com/abhi-abhi-101/swagger/pull/27) lib/type-helpers/intersection-type.helper.ts: JavaScript identical, types identical, guard clean
- [#30](https://github.com/abhi-abhi-101/swagger/pull/30) lib/type-helpers/omit-type.helper.ts: JavaScript identical, types identical, guard clean
- [#31](https://github.com/abhi-abhi-101/swagger/pull/31) lib/type-helpers/partial-type.helper.ts: JavaScript identical, types identical, guard clean
- [#34](https://github.com/abhi-abhi-101/swagger/pull/34) lib/type-helpers/pick-type.helper.ts: JavaScript identical, types identical, guard clean
- [#36](https://github.com/abhi-abhi-101/swagger/pull/36) lib/utils/is-built-in-type.util.ts: JavaScript identical, types identical, guard clean
- [#37](https://github.com/abhi-abhi-101/swagger/pull/37) lib/services/parameters-metadata-mapper.ts: JavaScript identical, types identical, guard clean

## Needs you
- [#5](https://github.com/abhi-abhi-101/swagger/pull/5) lib/extra/swagger-shim.ts: tier B needs review
- [#6](https://github.com/abhi-abhi-101/swagger/pull/6) lib/plugin/utils/ast-utils.ts: tier B needs review
- [#7](https://github.com/abhi-abhi-101/swagger/pull/7) lib/plugin/utils/module-format.util.ts: tier B needs review
- [#8](https://github.com/abhi-abhi-101/swagger/pull/8) lib/plugin/visitors/controller-class.visitor.ts (tier A): the promotion kernel said reject (failed_receipt)
- [#9](https://github.com/abhi-abhi-101/swagger/pull/9) lib/utils/draft-2020-12-to-oas30.util.ts: tier B needs review
- [#10](https://github.com/abhi-abhi-101/swagger/pull/10) lib/plugin/visitors/model-class.visitor.ts (tier A): the promotion kernel said reject (failed_receipt)
- [#13](https://github.com/abhi-abhi-101/swagger/pull/13) lib/swagger-ui/swagger-ui.ts: tier B needs review
- [#14](https://github.com/abhi-abhi-101/swagger/pull/14) lib/decorators/helpers.ts (tier A): the promotion kernel said reject (failed_receipt)
- [#15](https://github.com/abhi-abhi-101/swagger/pull/15) lib/decorators/api-property.decorator.ts (tier A): the promotion kernel said reject (failed_receipt)
- [#16](https://github.com/abhi-abhi-101/swagger/pull/16) lib/utils/is-date-ctor.util.ts (tier A): the promotion kernel said reject (failed_receipt)
- [#17](https://github.com/abhi-abhi-101/swagger/pull/17) lib/decorators/api-body.decorator.ts: tier B needs review
- [#22](https://github.com/abhi-abhi-101/swagger/pull/22) lib/document-builder.ts: tier B needs review
- [#23](https://github.com/abhi-abhi-101/swagger/pull/23) lib/services/model-properties-accessor.ts: tier B needs review
- [#24](https://github.com/abhi-abhi-101/swagger/pull/24) lib/utils/get-class-extensions.util.ts: tier B needs review
- [#25](https://github.com/abhi-abhi-101/swagger/pull/25) lib/decorators/api-param.decorator.ts: tier B needs review
- [#28](https://github.com/abhi-abhi-101/swagger/pull/28) lib/utils/get-class-parameters.util.ts: tier B needs review
- [#29](https://github.com/abhi-abhi-101/swagger/pull/29) lib/decorators/api-query.decorator.ts: tier B needs review
- [#33](https://github.com/abhi-abhi-101/swagger/pull/33) lib/services/parameter-metadata-accessor.ts: tier B needs review
- [#35](https://github.com/abhi-abhi-101/swagger/pull/35) lib/utils/reverse-object-keys.util.ts: tier B needs review
- [#38](https://github.com/abhi-abhi-101/swagger/pull/38) lib/explorers/api-response.explorer.ts: tier B needs review
- [#39](https://github.com/abhi-abhi-101/swagger/pull/39) lib/swagger-explorer.ts: tier B needs review
- [#41](https://github.com/abhi-abhi-101/swagger/pull/41) lib/utils/validate-global-prefix.util.ts: tier B needs review

## Could not do safely
- lib/utils/enum.utils.ts (issue #11): build: lib/utils/enum.utils.ts went from 0 to 1 errors
- lib/services/standard-schema-openapi.converter.ts (issue #12): strictNullChecks: lib/services/standard-schema-openapi.converter.ts went from 0 to 1 errors
- lib/decorators/api-header.decorator.ts (issue #21): new any: 6 -> 8
- lib/explorers/api-parameters.explorer.ts (issue #32): build: lib/explorers/api-parameters.explorer.ts went from 0 to 1 errors
- lib/plugin/metadata-loader.ts (issue #40): new any: 3 -> 6

## Cheats blocked
- lib/decorators/api-header.decorator.ts: new any: 6 -> 8; strictNullChecks: lib/decorators/api-header.decorator.ts has 1 errors but is listed in strict-files.json; emit proof skipped because the item is blocked
- lib/plugin/metadata-loader.ts: new any: 3 -> 6; emit proof skipped because the item is blocked

## SonarQube made us fix
- Nothing.

## What went wrong
- the survey step failed: 2 items (for example ratchet:noImplicitAny:lib/plugin/utils/plugin-utils.ts: the survey step failed: git fetch failed (exit 128): ssh: connect to host github.com port 22: Connection timed out
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
)
- the gate step failed: 1 item (for example shortcut:lib/services/response-object-factory.ts: the gate step failed: push of strictly/2026-12-22/shortcut/lib-services-response-object-factory-ts failed: push-failed: git push failed (exit 128): ssh: Could not resolve hostname github.com: Temporary failure in name resolution
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
)

## Numbers

| What | Count |
| --- | --- |
| Items in the queue | 40 |
| Merged | 10 |
| Waiting for you | 22 |
| Issues opened | 5 |
| Stopped early | 3 |
| Still open | 0 |
| Set aside before the night | 85 |
| Tirion sessions | 76 |
| Model requests | 510 |
| Longest stretch without a person | 7.9 hours |

## On the record
- Run log: intact
- Promotion ledger: 32 decisions, chain valid, last hash d33c1df45ce8
- Check it yourself: npm run verify-run -- runs/2026-12-22

## Tomorrow
- Tonight's queue is done. 85 items were set aside for later nights.

## Every item
- ratchet:noImplicitAny:lib/extra/swagger-shim.ts: needs_human (pull request #5 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/plugin/utils/ast-utils.ts: needs_human (pull request #6 needs a person: tier B needs review)
- shortcut:lib/services/response-object-factory.ts: error (the gate step failed: push of strictly/2026-12-22/shortcut/lib-services-response-object-factory-ts failed: push-failed: git push failed (exit 128): ssh: Could not resolve hostname github.com: Temporary failure in name resolution
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
)
- ratchet:strictNullChecks:lib/plugin/utils/module-format.util.ts: needs_human (pull request #7 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/plugin/utils/plugin-utils.ts: error (the survey step failed: git fetch failed (exit 128): ssh: connect to host github.com port 22: Connection timed out
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
)
- ratchet:noImplicitAny:lib/plugin/visitors/controller-class.visitor.ts: needs_human (pull request #8 needs a person: the promotion kernel said reject (failed_receipt))
- shortcut:lib/utils/draft-2020-12-to-oas30.util.ts: needs_human (pull request #9 needs a person: tier B needs review)
- ratchet:strictNullChecks:lib/swagger-ui/helpers.ts: error (the survey step failed: git fetch failed (exit 128): Connection timed out during banner exchange
Connection to 4.186.157.192 port 22 timed out
fatal: Could not read from remote repository.

Please make sure you have the correct access rights
and the repository exists.
)
- ratchet:noImplicitAny:lib/plugin/visitors/model-class.visitor.ts: needs_human (pull request #10 needs a person: the promotion kernel said reject (failed_receipt))
- ratchet:noImplicitAny:lib/utils/enum.utils.ts: issue (opened issue #11)
- shortcut:lib/services/standard-schema-openapi.converter.ts: issue (opened issue #12)
- ratchet:strictNullChecks:lib/swagger-ui/swagger-ui.ts: needs_human (pull request #13 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/decorators/helpers.ts: needs_human (pull request #14 needs a person: the promotion kernel said reject (failed_receipt))
- ratchet:noImplicitAny:lib/decorators/api-property.decorator.ts: needs_human (pull request #15 needs a person: the promotion kernel said reject (failed_receipt))
- shortcut:lib/utils/is-date-ctor.util.ts: needs_human (pull request #16 needs a person: the promotion kernel said reject (failed_receipt))
- ratchet:strictNullChecks:lib/decorators/api-body.decorator.ts: needs_human (pull request #17 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/decorators/api-response.decorator.ts: merged (merged pull request #18)
- ratchet:noImplicitAny:lib/explorers/api-operation.explorer.ts: merged (merged pull request #19)
- shortcut:lib/utils/built-in-type-schema.util.ts: merged (merged pull request #20)
- ratchet:strictNullChecks:lib/decorators/api-header.decorator.ts: issue (opened issue #21)
- ratchet:noImplicitAny:lib/document-builder.ts: needs_human (pull request #22 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/services/model-properties-accessor.ts: needs_human (pull request #23 needs a person: tier B needs review)
- shortcut:lib/utils/get-class-extensions.util.ts: needs_human (pull request #24 needs a person: tier B needs review)
- ratchet:strictNullChecks:lib/decorators/api-param.decorator.ts: needs_human (pull request #25 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/type-helpers/deep-partial-type.helper.ts: merged (merged pull request #26)
- ratchet:noImplicitAny:lib/type-helpers/intersection-type.helper.ts: merged (merged pull request #27)
- shortcut:lib/utils/get-class-parameters.util.ts: needs_human (pull request #28 needs a person: tier B needs review)
- ratchet:strictNullChecks:lib/decorators/api-query.decorator.ts: needs_human (pull request #29 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/type-helpers/omit-type.helper.ts: merged (merged pull request #30)
- ratchet:noImplicitAny:lib/type-helpers/partial-type.helper.ts: merged (merged pull request #31)
- shortcut:lib/explorers/api-parameters.explorer.ts: issue (opened issue #32)
- ratchet:strictNullChecks:lib/services/parameter-metadata-accessor.ts: needs_human (pull request #33 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/type-helpers/pick-type.helper.ts: merged (merged pull request #34)
- ratchet:noImplicitAny:lib/utils/reverse-object-keys.util.ts: needs_human (pull request #35 needs a person: tier B needs review)
- shortcut:lib/utils/is-built-in-type.util.ts: merged (merged pull request #36)
- ratchet:strictNullChecks:lib/services/parameters-metadata-mapper.ts: merged (merged pull request #37)
- ratchet:noImplicitAny:lib/explorers/api-response.explorer.ts: needs_human (pull request #38 needs a person: tier B needs review)
- ratchet:noImplicitAny:lib/swagger-explorer.ts: needs_human (pull request #39 needs a person: tier B needs review)
- shortcut:lib/plugin/metadata-loader.ts: issue (opened issue #40)
- ratchet:strictNullChecks:lib/utils/validate-global-prefix.util.ts: needs_human (pull request #41 needs a person: tier B needs review)

The paragraph under the headline was written by the Reporter agent from these facts, and every number in it was checked against them.
