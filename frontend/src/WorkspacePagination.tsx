type Navigation = { canPrevious: boolean; canNext: boolean; previous: () => void; next: () => void }

export function WorkspacePagination({ navigation, items }: { navigation: Navigation; items: string }) {
  if (!navigation.canPrevious && !navigation.canNext) return null
  return <nav className="actions workspace-actions" aria-label={`${items} pages`}>
    <button className="button" type="button" disabled={!navigation.canPrevious} onClick={navigation.previous}>Previous page</button>
    <button className="button" type="button" disabled={!navigation.canNext} onClick={navigation.next}>Next page</button>
  </nav>
}
