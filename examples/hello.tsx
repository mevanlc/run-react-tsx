import { useState } from 'react'

export default function Hello() {
  const [count, setCount] = useState(0)
  return (
    <main style={{ fontFamily: 'system-ui, sans-serif', padding: '2rem' }}>
      <h1>Hello from run-react-tsx</h1>
      <p>Edit this file and save — the page hot-reloads.</p>
      <button onClick={() => setCount((c) => c + 1)}>Clicked {count} times</button>
    </main>
  )
}
