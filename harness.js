import { registerSchema, unregisterSchema } from "@hyperjump/json-schema/draft-2020-12"
import { annotate }                          from "@hyperjump/json-schema/annotations/experimental"
import * as AnnotatedInstance                from "@hyperjump/json-schema/annotated-instance/experimental"
import * as fs                               from "fs"
import * as path                             from "path"
import { fileURLToPath }                     from "url"


const __dirname = path.dirname(fileURLToPath(import.meta.url))

// Actual test files live in annotations/tests/ subfolder
const ANNOTATIONS_DIR = path.join(
  __dirname,
  "./JSON-Schema-Test-Suite/annotations/tests"
)

//      Testing against draft-2020-12
const OUR_DRAFT = 2020
const DIALECT   = "https://json-schema.org/draft/2020-12/schema"

//      COMPATIBILITY CHECK 

function draftToNumber(str) {
  return parseInt(str.trim(), 10)
}

function isCompatible(compatibility) {
  if (!compatibility) return true

  const constraints = String(compatibility).split(",").map(s => s.trim())

  return constraints.every(constraint => {
    if (constraint.startsWith("=")) {
      return OUR_DRAFT === draftToNumber(constraint.slice(1))
    }
    if (constraint.startsWith("<=")) {
      return OUR_DRAFT <= draftToNumber(constraint.slice(2))
    }
    return OUR_DRAFT >= draftToNumber(constraint)
  })
}

//     COLLECT ANNOTATIONS 

function getInstanceLocation(node) {
  const uri       = AnnotatedInstance.uri(node)
  const hashIndex = uri.indexOf("#")
  const fragment  = hashIndex >= 0 ? uri.slice(hashIndex) : "#"

  return fragment === "#" ? "" : fragment.slice(1)
}

const ANNOTATION_KEYWORDS = [
  "title",
  "description", 
  "default",
  "examples",
  "readOnly",
  "writeOnly",
  "deprecated",
  "contentMediaType",
  "contentEncoding",
  "contentSchema",
  "format",
  "x-unknownKeyword"   
]

function collectAnnotations(instance, dialect) {
  const collected = []

  function walk(node) {
    const instanceLocation = getInstanceLocation(node)

    for (const keyword of ANNOTATION_KEYWORDS) {
      try {
        const values = AnnotatedInstance.annotation(node, keyword, dialect)

        for (const value of values) {
          collected.push({
            keyword,
            instanceLocation,
            value
          })
        }
      } catch (_) {
        console.log('keyword not supported ');
      }
    }

    if (AnnotatedInstance.typeOf(node) === "object") {
      for (const [, child] of AnnotatedInstance.entries(node)) {
        walk(child)
      }
    } else if (AnnotatedInstance.typeOf(node) === "array") {
      for (const child of AnnotatedInstance.iter(node)) {
        walk(child)
      }
    }
  }

  walk(instance)
  return collected
}
//     CHECK ONE ASSERTION 

function assertionPasses(assertion, collected) {
  const { location, keyword, expected } = assertion

  const matching = collected.filter(ann =>
    ann.instanceLocation === location &&
    ann.keyword          === keyword
  )

  const expectedEntries = Object.entries(expected)

  if (expectedEntries.length === 0) {
    const passes = matching.length === 0
    return {
      passes,
      detail: passes
        ? null
        : `Expected NO "${keyword}" at "${location}" but found: ${JSON.stringify(matching)}`
    }
  }

  const expectedValues  = Object.values(expected)
  const collectedValues = matching.map(ann => JSON.stringify(ann.value))

  const missing = expectedValues.filter(ev =>
    !collectedValues.includes(JSON.stringify(ev))
  )

  const passes = missing.length === 0
  return {
    passes,
    detail: passes
      ? null
      : `Missing values for "${keyword}" at "${location}". Expected: ${JSON.stringify(expectedValues)}, Got: ${JSON.stringify(matching.map(a => a.value))}`
  }
}

function testPasses(assertions, collected) {
  const results = assertions.map(a => assertionPasses(a, collected))
  const allPass = results.every(r => r.passes)
  const details = results.filter(r => !r.passes).map(r => r.detail)
  return { allPass, details }
}

//     RUN ONE TEST 

async function runTest(schema, externalSchemas, instance, assertions) {
  const schemaId      = "https://example.com/test-" + Date.now() + "-" + Math.random()
  const registeredIds = [schemaId]

  try {
    if (externalSchemas) {
      for (const [uri, extSchema] of Object.entries(externalSchemas)) {
        registerSchema(extSchema, uri)
        registeredIds.push(uri)
      }
    }

    registerSchema({
      "$schema": DIALECT, 
      ...schema,
      "$id": schemaId
    }, schemaId)

    const annotatedTree = await annotate(schemaId, instance)

    const collected = collectAnnotations(annotatedTree, DIALECT)

    const { allPass, details } = testPasses(assertions, collected)

    return { passed: allPass, collected, details }

  } catch (err) {
    return { passed: false, error: err.message }

  } finally {
    for (const id of registeredIds) {
      try { unregisterSchema(id) } catch (_) {}
    }
  }
}

//     MAIN RUNNER 

async function runAll() {

  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")
  console.log("🧪 Annotation Test Harness — @hyperjump/json-schema")
  console.log("📌 Testing against: draft-2020-12")
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━\n")

  let totalTests   = 0
  let passedTests  = 0
  let failedTests  = 0
  let skippedTests = 0
  const failures   = []

  const files = fs.readdirSync(ANNOTATIONS_DIR)
    .filter(f => f.endsWith(".json"))
    .sort()

  for (const filename of files) {
    const filepath = path.join(ANNOTATIONS_DIR, filename)
    const fileData = JSON.parse(fs.readFileSync(filepath, "utf-8"))

    if (!fileData.suite || !Array.isArray(fileData.suite)) {
      console.log(`  ⏭️  Skipping ${filename} (no suite array found)`)
      continue
    }

    console.log(`\n📄 ${filename} — ${fileData.description}`)

    for (const testCase of fileData.suite) {

      if (!isCompatible(testCase.compatibility)) {
        const count = testCase.tests?.length ?? 0
        console.log(
          `  ⏭️  Skipped: "${testCase.description}"` +
          ` (compatibility: "${testCase.compatibility}", ${count} test${count !== 1 ? "s" : ""})`
        )
        skippedTests += count
        continue
      }

      for (const test of testCase.tests) {
        totalTests++

        const result = await runTest(
          testCase.schema,
          testCase.externalSchemas ?? null,
          test.instance,
          test.assertions
        )

        if (result.passed) {
          passedTests++
          console.log(`  ✅ ${testCase.description}`)
        } else {
          failedTests++
          console.log(`  ❌ ${testCase.description}`)

          failures.push({
            file:          filename,
            testCase:      testCase.description,
            compatibility: testCase.compatibility ?? "any",
            schema:        testCase.schema,
            instance:      test.instance,
            assertions:    test.assertions,
            collected:     result.collected,
            details:       result.details,
            error:         result.error
          })
        }
      }
    }
  }

  //     FINAL REPORT 

  console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")
  console.log("📊 RESULTS")
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")
  console.log(`✅ Passed  : ${passedTests}`)
  console.log(`❌ Failed  : ${failedTests}`)
  console.log(`⏭️  Skipped : ${skippedTests}`)
  console.log(`📝 Total   : ${totalTests}`)

  const score = totalTests > 0
    ? ((passedTests / totalTests) * 100).toFixed(1)
    : "0.0"
  console.log(`📈 Score   : ${score}%`)

  //    Failure details 

  if (failures.length > 0) {
    console.log("\n━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")
    console.log("❌ FAILURE DETAILS")
    console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")

    for (const f of failures) {
      console.log(`\n📄 File     : ${f.file}`)
      console.log(`   Test     : "${f.testCase}"`)

      if (f.error) {
        console.log(`   Error    : ${f.error}`)
      } else {
        if (f.details?.length > 0) {
          console.log(`   Why failed:`)
          f.details.forEach(d => console.log(`     → ${d}`))
        }
        console.log(`   Instance : ${JSON.stringify(f.instance)}`)
        console.log(`   Expected assertions:`)
        console.log(JSON.stringify(f.assertions, null, 2)
          .split("\n").map(l => "     " + l).join("\n"))
        console.log(`   Collected (relevant):`)
        const locs = new Set(f.assertions.map(a => a.location))
        const relevant = f.collected?.filter(c => locs.has(c.instanceLocation)) ?? []
        console.log(JSON.stringify(relevant, null, 2)
          .split("\n").map(l => "     " + l).join("\n"))
      }
    }
  }

  //     Save results 

  fs.writeFileSync("results.json", JSON.stringify({
    library:  "@hyperjump/json-schema",
    draft:    "draft-2020-12",
    passed:   passedTests,
    failed:   failedTests,
    skipped:  skippedTests,
    total:    totalTests,
    score:    `${score}%`,
    failures
  }, null, 2))

  console.log("\n💾 Results saved to results.json")
  console.log("━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━")
}

runAll().catch(err => {
  console.error("💥 Fatal error:", err)
  process.exit(1)
})