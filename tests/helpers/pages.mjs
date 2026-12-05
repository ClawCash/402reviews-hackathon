// A small article page for the page-extractor tests.
const longText = "Agents pay for data. ".repeat(100).trim()
export const ARTICLE = `<!doctype html><html><head>
<title>Paying agents &amp; their APIs</title>
<meta name="description" content="How agents buy API calls">
<script>var tracking = 1</script><style>p{}</style>
</head><body>
<nav><a href="/menu">Menu</a></nav>
<table class="infobox"><tr><td>Sidebar junk</td></tr></table>
<main><h1>Paying agents</h1><p>${longText}<sup>[1]</sup></p>
<p>See <a href="https://x402.org/spec">the spec</a> and <a href="/about">about</a>,
and <a href="http://insecure.example/">this</a>.</p></main>
<footer>Footer</footer></body></html>`
