import { Module } from "@medusajs/framework/utils"
import StudioPhotoModuleService from "./service"

export const STUDIO_PHOTO_MODULE = "studioPhoto"
export default Module(STUDIO_PHOTO_MODULE, { service: StudioPhotoModuleService })
