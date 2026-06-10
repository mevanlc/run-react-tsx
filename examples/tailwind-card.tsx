export default function Card() {
  return (
    <div className="min-h-screen flex items-center justify-center bg-gray-100">
      <div className="bg-white rounded-xl shadow-lg p-8 max-w-sm">
        <h1 className="text-2xl font-bold text-gray-900">Tailwind works</h1>
        <p className="mt-2 text-sm text-gray-600">Styled entirely with utility classes.</p>
        <button className="mt-4 px-4 py-2 bg-blue-600 text-white rounded-lg hover:bg-blue-700">
          Click me
        </button>
      </div>
    </div>
  )
}
