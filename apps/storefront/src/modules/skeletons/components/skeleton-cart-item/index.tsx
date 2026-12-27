import { Table } from "@modules/common/components/ui"

const SkeletonCartItem = () => {
  return (
    <Table.Row className="rf-cart-row w-full">
      <Table.Cell className="!pl-0 !pr-2 py-4 w-16 desktop:w-24">
        <div className="w-16 min-h-16 desktop:w-24 desktop:min-h-24 bg-panel-sunken rounded-panel animate-pulse" />
      </Table.Cell>
      <Table.Cell className="min-w-0 !px-2 text-left">
        <div className="flex flex-col gap-y-2">
          <div className="h-5 w-32 max-w-full bg-panel-sunken animate-pulse" />
          <div className="h-5 w-24 max-w-full bg-panel-sunken animate-pulse" />
        </div>
        <div className="mt-2 min-h-11 w-28 max-w-full bg-panel-sunken animate-pulse desktop:hidden" />
      </Table.Cell>
      <Table.Cell className="hidden desktop:table-cell">
        <div className="flex gap-2 items-center">
          <div className="w-6 h-8 bg-panel-sunken animate-pulse" />
          <div className="w-14 h-10 bg-panel-sunken animate-pulse" />
        </div>
      </Table.Cell>
      <Table.Cell className="hidden desktop:table-cell">
        <div className="flex gap-2">
          <div className="w-12 h-6 bg-panel-sunken animate-pulse" />
        </div>
      </Table.Cell>
      <Table.Cell className="!pr-0 text-right">
        <div className="flex gap-2 justify-end">
          <div className="w-12 h-6 bg-panel-sunken animate-pulse" />
        </div>
      </Table.Cell>
    </Table.Row>
  )
}

export default SkeletonCartItem
