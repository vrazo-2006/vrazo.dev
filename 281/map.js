const nodes = document.querySelectorAll('.map button')
const heading = document.querySelector('.topics h2')
const list = document.querySelector('.topics ul')
const topics = {
  Algorithms: ['Dynamic Programming'],
  Graphs: ['Graph traversal', 'Shortest paths'],
  Containers: ['Vectors', 'Hash tables', 'Priority queues'],
  Runtime: ['Big O', 'Amortized analysis'],
}

for (const node of nodes) {
  node.addEventListener('click', () => {
    for (const button of nodes) button.setAttribute('aria-pressed', button === node)
    heading.textContent = node.textContent
    document.querySelector('#selection-sort').hidden = node.textContent !== 'Algorithms'
    list.replaceChildren(...topics[node.textContent].map(topic => {
      const item = document.createElement('li')
      item.textContent = topic
      return item
    }))
  })
}
