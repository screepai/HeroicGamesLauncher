import { addHandler } from 'backend/ipc'
import { getLiveRoute, getShorekeeperPhoneLink } from './walkthroughHub'

addHandler('shorekeeper.getPhoneLink', async () => getShorekeeperPhoneLink())
addHandler('walkthrough.getLiveRoute', async () => getLiveRoute())
